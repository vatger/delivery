"""Builds delivery-course.mbz, a Moodle course for controllers (restore it with Moodle's course restore).

Run: python moodle/build.py
Screenshots come from the manual. Keep the texts in step with frontend/src/manual/*.mdx and shortcuts.ts.
The backup uses the Moodle 3.11 layout: newer versions upgrade it while restoring.
"""

import hashlib
import re
import time
import xml.etree.ElementTree as ET
import zipfile
from html import escape
from pathlib import Path

HERE = Path(__file__).parent
IMAGES = HERE.parent / "frontend/src/manual/img"
OUT = HERE / "delivery-course.mbz"

TITLE = "Delivery: clearance delivery in the browser"
SHORT = "DELIVERY"
SUMMARY = """<p>Delivery is a departure list for VATSIM clearance delivery in the browser. It suggests SID, initial climb
and squawk for every flight plan and writes them into EuroScope. In this course you connect it to EuroScope, learn to
read the flight list, and give clearances, start-up and datalink clearances with it.</p>
<p>You should already know EuroScope and the clearance delivery procedures of your airport. This course teaches the
tool, not the procedures.</p>"""


def shot(name, caption):
    return (
        f'<p><img src="@@PLUGINFILE@@/{name}.png" alt="{escape(caption)}" style="max-width:100%;height:auto" />'
        f"<br /><small>{escape(caption)}</small></p>"
    )


# (section title, section summary, [(page title, html)])
SECTIONS = [
    (
        "1. Get started",
        "<p>What Delivery does for you, and how to see that it is ready.</p>",
        [
            (
                "How Delivery works",
                """<p>Three parts work together:</p>
<ul>
<li><strong>EuroScope with the Delivery plugin</strong> sends flights, runways and stands, and carries out what you
decide.</li>
<li><strong>The Delivery server</strong> works out SID, initial climb and squawk for each flight plan, using the vSID
rules of the airport.</li>
<li><strong>The browser</strong> shows the flight list. This is where you work.</li>
</ul>
<p>For every open IFR flight, Delivery writes the best SID, runway and initial climb into EuroScope on its own. New
flights also get a squawk from CCAMS or TopSky. <strong>The clearance itself is always your decision:</strong> you check
the values and confirm.</p>
<p>The full manual is on the Delivery site under <code>/docs</code>. You can read it without logging in.</p>""",
            ),
            (
                "Before you start",
                """<p>The plugin is normally already set up for you. Log in on the Delivery page and look at the top
bar.</p>"""
                + shot("top-bar", "The top bar: airport, time, connections, runways, then the switches.")
                + """<p>You are ready when:</p>
<ul>
<li><strong>Backend</strong> and <strong>EuroScope</strong> have a green dot,</li>
<li>the airport and the runways in use are right, and</li>
<li>there is no <strong>READ-ONLY</strong>.</li>
</ul>
<h4>READ-ONLY</h4>
<p>Only one controller works an airport. Everyone else sees that controller's list and cannot change anything. This is
normal if you are an observer or another controller already works the airport.</p>
<h4>EuroScope is not connected</h4>
<p>Your plugin may still need your personal token. Click the key icon in the top bar, create a token, and copy the
command into the EuroScope command line. Then save the EuroScope settings. You only do this once.</p>"""
                + shot("token-dialog", "The plugin token dialog with the command to copy.")
                + """<p><strong>Keep the token to yourself.</strong> It ties the plugin to your login.</p>
<p>If something else does not work, the <strong>Setup</strong> page of the manual (<code>/docs</code>) has a
troubleshooting list.</p>""",
            ),
        ],
    ),
    (
        "2. Read the flight list",
        "<p>Find the next flight to work on, and see what it still needs.</p>",
        [
            (
                "Sections and status colours",
                shot("flight-list", "The flight list with the detail panel of the selected flight at the bottom.")
                + """<p>Every departure with a flight plan is in one of three sections:</p>
<ul>
<li><strong>Cleared, awaiting start-up:</strong> clearance given, start-up not yet.</li>
<li><strong>Clearance:</strong> waiting for clearance.</li>
<li><strong>Start-up given:</strong> folded away. <kbd>X</kbd> shows or hides it.</li>
</ul>
<p>The chips in each section header change the sorting.</p>
<h4>The stripe on the left of each row</h4>
<table border="1" cellpadding="6">
<thead><tr><th>Status</th><th>Meaning</th></tr></thead>
<tbody>
<tr><td>No SID (red)</td><td>No rule matches. Pick a SID by hand.</td></tr>
<tr><td>To do (amber)</td><td>There is a suggestion that is not in EuroScope yet.</td></tr>
<tr><td>Ready (blue)</td><td>SID and climb are set. Only the clearance is missing.</td></tr>
<tr><td>Cleared (green)</td><td>Clearance given.</td></tr>
<tr><td>VFR (grey)</td><td>VFR flight, no SID.</td></tr>
</tbody>
</table>""",
            ),
            (
                "The columns",
                """<p>Hover over a column header for a short description. These are the columns you will use most:</p>
<table border="1" cellpadding="6">
<thead><tr><th>Column</th><th>What it shows</th></tr></thead>
<tbody>
<tr><td>REQ</td><td>The pilot's request (clearance, start-up, pushback, taxi, runway departure), the place in the queue
and the minutes waiting.</td></tr>
<tr><td>VDGS</td><td>Request from the vIFF VDGS. <code>STUP</code> is a silent start-up request.</td></tr>
<tr><td>TOBT</td><td>White: set by the pilot or ATC. Grey: nobody reported one, so CDM took the EOBT. Grey italics: no
TOBT, this is the filed EOBT.</td></tr>
<tr><td>TSAT</td><td>Turns green inside the start-up window, 5 minutes either side of the TSAT.</td></tr>
<tr><td>RWY, SID, CFL, SQK</td><td>What goes into the clearance. Amber means a suggestion that is not in EuroScope
yet. A dot in front of the climb means climb via SID.</td></tr>
<tr><td>GND</td><td>Ground state.</td></tr>
<tr><td>Apron</td><td>The apron frequency for the flight, from its stand.</td></tr>
<tr><td>DCL</td><td>State of the datalink clearance.</td></tr>
<tr><td>RMK</td><td>The EuroScope scratchpad and the TopSky remark.</td></tr>
<tr><td>Notes</td><td>The internal note, then warnings.</td></tr>
</tbody>
</table>
<h4>Remark or note?</h4>
<p>A remark (<kbd>P</kbd>) goes into EuroScope. A note (<kbd>I</kbd>) stays in Delivery: every Delivery controller of
the airport sees it, and it is never written into EuroScope.</p>
<h4>Detail panel</h4>"""
                + shot("detail-panel", "Detail panel: route, equipment, stand, apron and the matching SIDs, best first.")
                + """<p>The panel below the list shows the selected flight and every matching SID. Clicking one writes it
into EuroScope. On small screens, some columns move here.</p>""",
            ),
            (
                "Working with the keyboard",
                """<p>Everything works with the mouse and with the keyboard. Press <kbd>?</kbd> in Delivery for the full
list. Learn these first:</p>
<table border="1" cellpadding="6">
<thead><tr><th>Key</th><th>Action</th></tr></thead>
<tbody>
<tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Select a flight</td></tr>
<tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>Select a field of the flight</td></tr>
<tr><td><kbd>Enter</kbd></td><td>On a field: edit it. Otherwise the next step: clearance, then start-up</td></tr>
<tr><td><kbd>Esc</kbd></td><td>Leave the field or close the dialog</td></tr>
<tr><td><kbd>F</kbd></td><td>Find a callsign</td></tr>
<tr><td><kbd>C</kbd></td><td>Clearance, or revoke it</td></tr>
<tr><td><kbd>U</kbd></td><td>Start-up</td></tr>
<tr><td><kbd>S</kbd></td><td>Pick a SID for the current runway</td></tr>
<tr><td><kbd>Shift+R</kbd></td><td>Pick a runway, then the SID</td></tr>
<tr><td><kbd>A</kbd></td><td>Initial climb, for example <code>5000</code>, <code>A50</code> or <code>FL70</code></td></tr>
<tr><td><kbd>Q</kbd></td><td>Squawk. Type a code, or press <kbd>Enter</kbd> on the empty field for a new one</td></tr>
<tr><td><kbd>R</kbd></td><td>Pilot request: clearance or start-up, depending on the section the flight is in</td></tr>
<tr><td><kbd>G</kbd></td><td>Ground state</td></tr>
<tr><td><kbd>L</kbd></td><td>Low visibility procedures (LVP) on or off. This changes which SIDs apply</td></tr>
</tbody>
</table>
<h4>Try it</h4>
<p>In your next session, find a flight with <kbd>F</kbd>, read its details in the panel, and go back to the list with
<kbd>Esc</kbd>, all without the mouse.</p>""",
            ),
            (
                "Keep the situation up to date",
                """<p>Delivery can only suggest the right SID and frequency if it knows the situation at the airport.
Check the top bar when you take over, and after every change.</p>
<table border="1" cellpadding="6">
<thead><tr><th>In the top bar</th><th>What it changes</th></tr></thead>
<tbody>
<tr><td><strong>DEP</strong> and <strong>ARR</strong></td><td>The runways in use, from EuroScope. SIDs are suggested for the
departure runways.</td></tr>
<tr><td><strong>LVP</strong> (<kbd>L</kbd>)</td><td>Low visibility procedures. Changes which SIDs apply.</td></tr>
<tr><td><strong>Areas &amp; rules</strong></td><td>Switches the areas and special rules of the airport on or off. This also
changes which SIDs apply.</td></tr>
<tr><td><strong>Aprons</strong></td><td>Which apron frequencies are staffed. Delivery takes this from EuroScope, and you can
override it. If an apron is not staffed, the flight gets the fallback frequency, or none if that is not staffed
either.</td></tr>
<tr><td>Loudspeaker</td><td>Sound for new DCL requests and silent start-up requests.</td></tr>
<tr><td><strong>CTOT</strong></td><td>Shows or hides the CTOT column. If it is hidden, a CTOT appears in Notes.</td></tr>
</tbody>
</table>
<p>The numbers on the right, for example <code>25C 3</code>, count the departures per runway from start-up to line-up.
They help you to spread the traffic.</p>""",
            ),
        ],
    ),
    (
        "3. Give a clearance",
        "<p>Check the values, confirm, and handle flights that do not fit the rules.</p>",
        [
            (
                "Requests and the queue",
                """<p>When several pilots call at once, let Delivery keep the order for you.</p>
<ol>
<li>A pilot asks for clearance and you cannot give it yet.</li>
<li>Find the flight (<kbd>F</kbd>) and press <kbd>R</kbd>.</li>
<li>The request appears in the REQ column, and the flight moves to the top of the Clearance section.</li>
</ol>
<p><code>C2 1m</code> means clearance request, second in the queue, waiting for 1 minute. The request ends on its own when
you give the clearance.</p>
<h4>R follows the flight</h4>
<table border="1" cellpadding="6">
<thead><tr><th>Section of the flight</th><th>What <kbd>R</kbd> records</th></tr></thead>
<tbody>
<tr><td>Clearance</td><td>Clearance request</td></tr>
<tr><td>Cleared, awaiting start-up</td><td>Start-up request, and the ASRT in CDM</td></tr>
<tr><td>Start-up given</td><td>Nothing. Delivery tells you that start-up is already given.</td></tr>
</tbody>
</table>
<p>For any other request, such as pushback or taxi, or to remove a request, press <kbd>W</kbd> and pick from the menu.
Requests are shared with vSID, so other controllers see them too.</p>""",
            ),
            (
                "Clear a flight",
                """<ol>
<li>Select the flight and press <kbd>C</kbd>.</li>
<li>Check SID, runway, initial climb and squawk. Read the warnings, if there are any.</li>
<li>Check the start-up switch (<kbd>U</kbd>).</li>
<li>Press <kbd>Enter</kbd> to confirm. EuroScope gets the SID, the climb and the clearance flag.</li>
</ol>"""
                + shot("clearance-dialog", "The clearance dialog. The line above the buttons says what is written into EuroScope.")
                + """<h4>Start-up together with the clearance</h4>
<p>The start-up switch is on by default only inside the TSAT window (5 minutes either side). Before it, after it and
without a TSAT it is off. You can change it with <kbd>U</kbd>.</p>
<h4>Warnings</h4>
<p>The dialog warns you when:</p>
<ul>
<li>the squawk is missing (0000, 2000 and 1234 count as missing),</li>
<li>the SID is not the suggested one,</li>
<li>the SID does not fit the aircraft's equipment, or</li>
<li>the flight plan check fails (see the last page of this section).</li>
</ul>
<h4>Revoke a clearance</h4>
<p>Press <kbd>C</kbd> on a cleared flight. It goes back to the open list. If the flight already has start-up,
<kbd>Enter</kbd> only takes back the start-up, and <kbd>C</kbd> revokes the clearance as well.</p>""",
            ),
            (
                "Change runway, climb, squawk or flight plan",
                """<p>Select the flight, press the key, type or pick the value, and confirm with <kbd>Enter</kbd>. Delivery
writes it into EuroScope. You can also click the field.</p>
<table border="1" cellpadding="6">
<thead><tr><th>You want to</th><th>Do this</th></tr></thead>
<tbody>
<tr><td>Change the runway</td><td><kbd>Shift+R</kbd>, pick the runway, then the SID</td></tr>
<tr><td>Change only the SID</td><td><kbd>S</kbd>, or click another SID in the detail panel</td></tr>
<tr><td>Change the initial climb</td><td><kbd>A</kbd>, then for example <code>5000</code> or <code>FL70</code></td></tr>
<tr><td>Assign a new squawk</td><td><kbd>Q</kbd>, then <kbd>Enter</kbd> on the empty field</td></tr>
<tr><td>Set a certain squawk</td><td><kbd>Q</kbd>, then type the code</td></tr>
<tr><td>Change the TOBT</td><td><kbd>B</kbd>, then the time as HHMM. This also works in the clearance dialog</td></tr>
<tr><td>Correct the flight plan</td><td><kbd>Shift+F</kbd></td></tr>
<tr><td>Leave a note for other Delivery controllers</td><td><kbd>I</kbd></td></tr>
</tbody>
</table>
<h4>Example: the pilot wants another runway</h4>
<p>DLH5MV is planned with runway 25C and the pilot asks for 18. Select the flight, press <kbd>Shift+R</kbd> and pick 18.
Then pick a SID from that runway. Check the new initial climb before you clear the flight: it can differ from the old
one.</p>""",
            ),
            (
                "SID, runway and the flight plan check",
                """<p>Delivery picks the SID from the vSID rules: runway in use, route, destination, aircraft type,
equipment, active areas and LVP. If you pick a SID by hand, Delivery keeps it.</p>
<h4>No SID found</h4>
<p>If no rule matches, the row has a red stripe and says why, for example <em>route does not match</em>.</p>
<ol>
<li>Read the reason and check the route. The flight plan may need to be corrected.</li>
<li>Press <kbd>S</kbd> to open the SID picker. SIDs for the flight's waypoint come first.</li>
<li>Press <kbd>Tab</kbd> in the picker if you need another runway.</li>
</ol>"""
                + shot("sid-picker", "The SID picker for a flight without a matching rule.")
                + """<h4>Flight plan check (VFPC)</h4>
<p>Delivery also checks the SID against the VFPC file of the airport. A mark next to the SID shows what fails:</p>
<table border="1" cellpadding="6">
<thead><tr><th>Mark</th><th>Problem</th></tr></thead>
<tbody>
<tr><td><code>SID</code></td><td>No entry fits the route or destination</td></tr>
<tr><td><code>ENG</code></td><td>Engine type</td></tr>
<tr><td><code>E/O</code></td><td>Even or odd level</td></tr>
<tr><td><code>MIN</code> / <code>MAX</code></td><td>Level too low or too high</td></tr>
<tr><td><code>FLR</code></td><td>Forbidden level</td></tr>
<tr><td><code>NAV</code></td><td>Equipment</td></tr>
</tbody>
</table>
<p>Hover over the mark for the reason. <strong>The check only informs you.</strong> It does not stop the clearance, so
you have to act on it.</p>
<p>To see or edit the whole flight plan, press <kbd>Shift+F</kbd>.</p>""",
            ),
        ],
    ),
    (
        "4. Start-up and CDM",
        "<p>Approve start-up at the right time and use the CDM functions.</p>",
        [
            (
                "Approve start-up",
                """<ol>
<li>Select a cleared flight and press <kbd>U</kbd>.</li>
<li>Check TSAT, CTOT and the apron frequency.</li>
<li>Press <kbd>Enter</kbd> to approve. EuroScope gets the ground state START UP.</li>
</ol>"""
                + shot("startup-dialog", "The start-up dialog with stand, apron frequency and CDM times.")
                + """<h4>Silent start-up request</h4>
<p><code>STUP</code> in the VDGS column means the pilot asked for start-up through the VDGS, without calling you. If you
approve with <kbd>Enter</kbd>, the start-up goes through the CDM plugin and the pilot sees the frequency on the
VDGS.</p>
<p><kbd>O</kbd> only sets the ground state in EuroScope. The pilot sees nothing, so you have to give the frequency by
voice.</p>""",
            ),
            (
                "CDM functions",
                """<p>With the CDM plugin loaded, the list shows its times. <kbd>M</kbd> opens a menu with every CDM
function.</p>"""
                + shot("cdm-menu", "The CDM menu. Type to filter it.")
                + """<table border="1" cellpadding="6">
<thead><tr><th>Key</th><th>Function</th></tr></thead>
<tbody>
<tr><td><kbd>T</kbd></td><td>TOBT now</td></tr>
<tr><td><kbd>B</kbd></td><td>Edit the TOBT (HHMM, empty removes it)</td></tr>
<tr><td><kbd>E</kbd></td><td>ASRT and REA on or off</td></tr>
<tr><td><kbd>N</kbd></td><td>Set REA. <kbd>Shift+N</kbd> removes it</td></tr>
</tbody>
</table>
<p>A spinner means that the CDM plugin has not answered yet.</p>
<h4>The CDM master</h4>
<p>CDM functions run only in the EuroScope of the <strong>CDM master</strong>. That can be you or another controller
who is connected to Delivery for the airport. The top bar shows who it is, for example <code>CDM EDDF_DEL</code>.</p>
<p>If <code>CDM</code> in the top bar is amber, no CDM master is connected to Delivery, or the vIFF server cannot be
reached. CDM functions and start-up through the VDGS are then refused. You can still use <kbd>O</kbd> in the start-up
dialog and give the frequency by voice.</p>""",
            ),
        ],
    ),
    (
        "5. Datalink clearance (DCL)",
        "<p>Answer clearance requests that pilots send through Hoppie.</p>",
        [
            (
                "Switch on DCL and answer requests",
                """<h4>Switch on the station</h4>
<ol>
<li>Click <strong>DCL</strong> in the top bar.</li>
<li>Enter your Hoppie logon code if you are asked for it. Save the EuroScope settings afterwards.</li>
<li>Switch the station on.</li>
</ol>
<p><strong>Do not run TopSky's DCL on the same station at the same time.</strong> Hoppie hands each message to only one
of them. If the top bar shows <code>EDDF in use</code>, the station is already online, in TopSky or with another
controller. You can only switch it on after the other side has logged off.</p>
<h4>Answer a request</h4>
<p>A new request plays a sound and shows <code>RCD</code> in the DCL column, or
<code>DCL RCD</code> in Notes on smaller screens. The header of the Clearance section shows
how many requests are open and how long the oldest has waited. Click it to go to that flight.</p>
<ol>
<li>Open the clearance with <kbd>C</kbd> as usual.</li>
<li>Check the values and the text the pilot will get. Add remarks if needed.</li>
<li>Press <kbd>Enter</kbd> to send it, or <kbd>V</kbd> to send the pilot back to voice.</li>
</ol>"""
                + shot("dcl-dialog", "The clearance dialog for a DCL request, with the text for the pilot.")
                + """<h4>The pilot's answer</h4>
<table border="1" cellpadding="6">
<thead><tr><th>DCL column</th><th>Meaning</th></tr></thead>
<tbody>
<tr><td><code>RCD</code></td><td>Request received. It is your turn.</td></tr>
<tr><td><code>WILCO</code></td><td>The pilot accepted. Only now is the clearance flag set.</td></tr>
<tr><td><code>UNABLE</code></td><td>The pilot cannot comply. Sort it out by voice.</td></tr>
<tr><td><code>STANDBY</code></td><td>The pilot needs more time.</td></tr>
<tr><td><code>T/O</code></td><td>Timeout, not take-off: you did not answer the request in time, or the pilot did not answer your
clearance. The pilot is sent back to voice.</td></tr>
<tr><td><code>R/T</code></td><td>You sent the pilot back to voice.</td></tr>
</tbody>
</table>""",
            ),
        ],
    ),
    (
        "6. Practice",
        "<p>Put the steps together and solve typical situations.</p>",
        [
            (
                "One flight from request to start-up",
                """<p>This is the normal flow for a flight that asks by voice:</p>
<ol>
<li>The pilot calls. Press <kbd>F</kbd> and type the callsign.</li>
<li>If you are busy, press <kbd>R</kbd> to put the flight into the queue.</li>
<li>Press <kbd>C</kbd> and check SID, runway, climb, squawk and warnings.</li>
<li>Read the clearance to the pilot from the dialog and check the readback.</li>
<li>Leave start-up off if the TSAT is still far away. Press <kbd>Enter</kbd>.</li>
<li>The flight is now in <strong>Cleared, awaiting start-up</strong>. When the pilot is ready and the TSAT is green, press
<kbd>U</kbd>.</li>
<li>Check the frequency, press <kbd>Enter</kbd>, and send the pilot to the apron frequency.</li>
<li>The flight moves to <strong>Start-up given</strong>.</li>
</ol>""",
            ),
            (
                "Typical situations",
                """<p>Think about what you would do first, then read the solution.</p>
<h4>1. Red stripe</h4>
<p>DLH760 asks for clearance. The SID column says <em>route does not match</em>.</p>
<p><strong>Solution:</strong> Check the route in the detail panel. If it is wrong, agree on a correct one with the pilot and
change it with <kbd>Shift+F</kbd>. If the route is fine, pick the SID with <kbd>S</kbd>. Then clear the flight as
usual.</p>
<h4>2. Three pilots at once</h4>
<p>Three pilots call for clearance within a few seconds.</p>
<p><strong>Solution:</strong> Press <kbd>R</kbd> on each flight in the order they called. Then work through the queue from
the top, <code>C1</code> first.</p>
<h4>3. Ready, but too early</h4>
<p>A cleared pilot reports ready for start-up. The TSAT is in 20 minutes and not green.</p>
<p><strong>Solution:</strong> Press <kbd>R</kbd> to record the start-up request and the ASRT. Tell the pilot to expect
start-up at the TSAT. Approve it with <kbd>U</kbd> once the TSAT is green.</p>
<h4>4. Cleared the wrong flight</h4>
<p>You confirmed the clearance for the wrong callsign.</p>
<p><strong>Solution:</strong> Select that flight, press <kbd>C</kbd> and revoke. It goes back to the Clearance section.</p>
<h4>5. Silent start-up, but CDM is amber</h4>
<p><code>STUP</code> is in the VDGS column, but <code>CDM</code> in the top bar is amber.</p>
<p><strong>Solution:</strong> Start-up through the VDGS is refused. Press <kbd>U</kbd>, then <kbd>O</kbd>, and give the
frequency by voice.</p>
<h4>6. The pilot answers UNABLE</h4>
<p>You sent a DCL, and the DCL column shows <code>UNABLE</code> in red.</p>
<p><strong>Solution:</strong> The clearance flag is not set. Clarify the problem by voice, change the values if needed, and
give the clearance by voice.</p>""",
            ),
        ],
    ),
]

QUIZ_SECTION = ("7. Final quiz", "<p>Check what you have learned. You can repeat the quiz as often as you like.</p>")
PASS_SHARE = 0.8

# (question, [correct answer, wrong answers...], explanation). Moodle shuffles the answers.
QUESTIONS = [
    (
        "A pilot asks for clearance, but you are busy. How do you put the flight into the queue?",
        ["Select the flight and press R", "Select the flight and press T", "Select the flight and press X",
         "Select the flight and press G"],
        "R records the clearance request. The flight moves to the top of the Clearance section, with its place in the queue.",
    ),
    (
        "The REQ column shows C2 5m. What does that mean?",
        ["Clearance request, second in the queue, waiting for 5 minutes", "Two clearances were given in the last 5 minutes",
         "The CTOT is in 5 minutes", "The pilot has to call again in 5 minutes"],
        "C stands for clearance, the number for the place in the queue, then the minutes waiting.",
    ),
    (
        "A cleared pilot reports ready, but the TSAT is in 20 minutes. What does R do for this flight?",
        ["It records the start-up request and the ASRT", "It approves start-up", "It records a new clearance request",
         "It revokes the clearance"],
        "R follows the section of the flight. Under Cleared, awaiting start-up it records the start-up request and the ASRT in CDM.",
    ),
    (
        "The SID of a flight is shown in amber. What does that mean?",
        ["It is a suggestion that is not in EuroScope yet", "The flight plan check failed", "The SID was picked by hand",
         "The pilot has not confirmed the SID"],
        "Amber values are suggestions that have not been written into EuroScope.",
    ),
    (
        "The pilot asks for another departure runway. What is the quickest way?",
        ["Press Shift+R, pick the runway, then the SID", "Press A and type the runway", "Press L and clear the flight again",
         "Press W and pick runway departure"],
        "Shift+R opens the runway choice and then the SIDs of that runway. Check the initial climb afterwards.",
    ),
    (
        "How do you assign a new squawk to the selected flight?",
        ["Press Q, then Enter on the empty field", "Press S, then Enter", "Press R twice", "Press Shift+F and delete the route"],
        "An empty squawk field asks CCAMS or TopSky for a new code. You can also type a certain code.",
    ),
    (
        "Low visibility procedures come into force at your airport. Why do you switch on LVP in Delivery?",
        ["Because it changes which SIDs apply", "Because it stops all start-ups", "Because it changes the TSATs",
         "Because it switches DCL off"],
        "LVP (L) is one of the conditions in the SID rules.",
    ),
    (
        "A row has a red stripe and no SID. What does that mean?",
        ["No rule matches, so you have to pick a SID by hand", "The flight is VFR",
         "The suggestion is not in EuroScope yet", "The pilot rejected the clearance"],
        "Red means that no rule matches. The SID column says why. Check the route, then open the picker with S.",
    ),
    (
        "You want to leave a message that the other Delivery controllers see but that is not written into EuroScope. What do you use?",
        ["The internal note (I)", "The remark (P)", "The ground state (G)", "The pilot request (R)"],
        "The internal note stays in Delivery. The remark goes into the EuroScope scratchpad and TopSky.",
    ),
    (
        "The TSAT of a flight is green. What does that tell you?",
        ["The flight is inside its start-up window (5 minutes either side of the TSAT)", "The pilot has confirmed the TSAT",
         "The flight already has start-up", "The flight has no CTOT"],
        "TSAT turns green inside the start-up window.",
    ),
    (
        "The TSAT is in 38 minutes and you open the clearance dialog. How is the start-up switch set by default?",
        ["Off, and you can still clear the flight without start-up", "On, because clearance and start-up always go together",
         "The dialog does not open before the TSAT window", "On, if the squawk is valid"],
        "The switch is on by default only inside the TSAT window. U changes it.",
    ),
    (
        "You gave the clearance to the wrong flight, which has no start-up yet. How do you take it back?",
        ["Select the flight, press C and revoke", "Select the flight and press Enter", "Press Esc", "Select the flight and press X"],
        "C revokes the clearance. Enter would open the start-up dialog, because the flight is waiting for start-up.",
    ),
    (
        "The mark E/O stands next to the SID. What happens when you confirm the clearance?",
        ["The clearance goes out anyway, because the check only informs you", "Delivery blocks the clearance",
         "Delivery corrects the cruising level", "Delivery picks another SID"],
        "E/O means that the even or odd level is wrong. The flight plan check never stops a clearance, so you have to act on it.",
    ),
    (
        "A flight is cleared and has start-up. You want to take back only the start-up. What do you press?",
        ["Enter", "C", "X", "Esc"],
        "Enter takes back the start-up. C revokes the clearance as well.",
    ),
    (
        "STUP appears in the VDGS column and you press O in the start-up dialog. What else do you have to do?",
        ["Give the frequency by voice", "Nothing, the pilot sees the frequency on the VDGS", "Send a DCL",
         "Set a new TOBT"],
        "O only sets the ground state in EuroScope. Only Enter sends the start-up through CDM to the VDGS.",
    ),
    (
        "CDM in the top bar is amber. What does that mean for you?",
        ["CDM functions and start-up through the VDGS are refused", "All TSATs have expired",
         "You are now the CDM master", "Clearances cannot be given"],
        "No CDM master is connected to Delivery, or the vIFF server cannot be reached. O in the start-up dialog still works.",
    ),
    (
        "The header of the Clearance section shows DCL 2 · DLH4HK 3 min. What does that mean?",
        ["Two DCL requests are open, and DLH4HK has waited longest, for 3 minutes",
         "DLH4HK has sent two requests in 3 minutes", "DLH4HK is second in the queue",
         "Two clearances were sent, and DLH4HK has 3 minutes left to answer"],
        "Click it to go straight to the flight that has waited longest.",
    ),
    (
        "You open a DCL request, but you want to give this clearance by voice. What do you press?",
        ["V", "Enter", "U", "O"],
        "V sends the pilot back to voice. Enter would send the clearance by datalink.",
    ),
    (
        "You have sent a clearance by DCL. When is the clearance flag set?",
        ["After the pilot's WILCO", "As soon as you send it", "When the pilot sends STANDBY", "At the TSAT"],
        "The flag is set only when the pilot has accepted with WILCO.",
    ),
    (
        "You have sent a clearance by DCL. Later the DCL column shows T/O. What does that mean?",
        ["The pilot did not answer in time", "The flight has taken off", "The pilot cannot comply",
         "The pilot asked for more time"],
        "T/O is a timeout. It also appears if you leave a request unanswered for too long.",
    ),
]

# --- Moodle backup format -------------------------------------------------------------------------------------------

VERSION = "2021051700"  # Moodle 3.11
NOW = int(time.time())
NULL = "$@NULL@$"
SYSTEM_CTX, COURSE_ID, COURSE_CTX = 1, 2, 10
HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'


def el(tag, value="", **attrs):
    """One element: a dict or list is nested markup, everything else escaped text."""
    a = "".join(f' {k}="{escape(str(v))}"' for k, v in attrs.items())
    if isinstance(value, dict):
        value = "".join(el(k, v) for k, v in value.items())
    elif isinstance(value, list):
        value = "".join(value)
    else:
        value = escape(str(value), quote=False)
    return f"<{tag}{a}>{value}</{tag}>"


files = {}  # path in the archive -> bytes
file_rows = []


def put(path, xml):
    files[path] = (HEAD + xml).encode()


def add_image(name, ctx):
    data = (IMAGES / name).read_bytes()
    sha = hashlib.sha1(data).hexdigest()
    files[f"files/{sha[:2]}/{sha}"] = data
    file_id = len(file_rows) + 1
    file_rows.append(
        el("file", {
            "contenthash": sha, "contextid": ctx, "component": "mod_page", "filearea": "content", "itemid": 0,
            "filepath": "/", "filename": name, "userid": NULL, "filesize": len(data), "mimetype": "image/png",
            "status": 0, "timecreated": NOW, "timemodified": NOW, "source": name, "author": NULL, "license": NULL,
            "sortorder": 0, "repositorytype": NULL, "repositoryid": NULL, "reference": NULL,
        }, id=file_id)
    )
    return file_id


def put_shared(base):
    """Files every course and activity folder needs, even if there is nothing in them."""
    put(f"{base}/roles.xml", el("roles", {"role_overrides": "", "role_assignments": ""}))
    put(f"{base}/filters.xml", el("filters", {"filter_actives": "", "filter_configs": ""}))
    put(f"{base}/comments.xml", el("comments"))
    put(f"{base}/calendar.xml", el("events"))


activities, sections = [], []


def put_activity(cm, kind, title, section_id, body, inforef, grade_items="", grade_item_number=NULL):
    base = f"activities/{kind}_{cm}"
    put(f"{base}/{kind}.xml", el("activity", [el(kind, body, id=cm)], id=cm, moduleid=cm, modulename=kind, contextid=100 + cm))
    put(f"{base}/module.xml", el("module", {
        "modulename": kind, "sectionid": section_id, "sectionnumber": section_id - 1, "idnumber": "", "added": NOW,
        "score": 0, "indent": 0, "visible": 1, "visibleoncoursepage": 1, "visibleold": 1, "groupmode": 0,
        "groupingid": 0, "completion": 2, "completiongradeitemnumber": grade_item_number,
        "completionview": int(kind == "page"), "completionexpected": 0, "availability": NULL, "showdescription": 0,
        "tags": "",
    }, id=cm, version=VERSION))
    put(f"{base}/inforef.xml", el("inforef", inforef))
    put(f"{base}/grades.xml", el("activity_gradebook", [el("grade_items", [grade_items]), el("grade_letters")]))
    put(f"{base}/xapistate.xml", el("states"))
    put_shared(base)
    activities.append((cm, kind, title, section_id))


def put_section(section_id, title, summary, cms):
    put(f"sections/section_{section_id}/section.xml", el("section", {
        "number": section_id - 1, "name": title, "summary": summary, "summaryformat": 1,
        "sequence": ",".join(map(str, cms)), "visible": 1, "availabilityjson": NULL, "timemodified": NOW,
    }, id=section_id))
    put(f"sections/section_{section_id}/inforef.xml", el("inforef"))
    sections.append((section_id, title))


def put_page(cm, title, html, section_id):
    ids = [add_image(n, 100 + cm) for n in re.findall(r"@@PLUGINFILE@@/([\w-]+\.png)", html)]
    refs = [el("fileref", [el("file", {"id": i}) for i in ids])] if ids else []
    put_activity(cm, "page", title, section_id, {
        "name": title, "intro": "", "introformat": 1, "content": html, "contentformat": 1, "legacyfiles": 0,
        "legacyfileslast": NULL, "display": 5,
        "displayoptions": 'a:2:{s:10:"printintro";s:1:"0";s:17:"printlastmodified";s:1:"0";}',
        "revision": 1, "timemodified": NOW,
    }, refs)


def put_quiz(cm, section_id):
    count = len(QUESTIONS)
    top, category = 1, 2
    questions, slots, answer_id = [], [], 0
    for q, (text, answers, why) in enumerate(QUESTIONS, 1):
        rows = []
        for i, answer in enumerate(answers):
            answer_id += 1
            rows.append(el("answer", {
                "answertext": escape(answer, quote=False), "answerformat": 1, "fraction": "1.0000000" if i == 0 else "0.0000000",
                "feedback": "", "feedbackformat": 1,
            }, id=answer_id))
        options = el("multichoice", {
            "layout": 0, "single": 1, "shuffleanswers": 1, "correctfeedback": "", "correctfeedbackformat": 1,
            "partiallycorrectfeedback": "", "partiallycorrectfeedbackformat": 1, "incorrectfeedback": "",
            "incorrectfeedbackformat": 1, "answernumbering": "abc", "shownumcorrect": 0, "showstandardinstruction": 0,
        }, id=q)
        fields = {
            "parent": 0, "name": f"{q:02d} {text}"[:250], "questiontext": f"<p>{escape(text, quote=False)}</p>",
            "questiontextformat": 1, "generalfeedback": f"<p>{escape(why, quote=False)}</p>", "generalfeedbackformat": 1,
            "defaultmark": "1.0000000", "penalty": "0.3333333", "qtype": "multichoice", "length": 1,
            "stamp": f"delivery+{NOW}+q{q}", "version": f"delivery+{NOW}+v{q}", "hidden": 0, "timecreated": NOW,
            "timemodified": NOW, "createdby": 2, "modifiedby": 2, "idnumber": NULL,
        }
        questions.append(el("question", [
            *(el(k, v) for k, v in fields.items()),
            el("plugin_qtype_multichoice_question", [el("answers", rows), options]),
            el("question_hints"), el("tags"),
        ], id=q))
        slots.append(el("question_instance", {
            "slot": q, "page": (q - 1) // 5 + 1, "requireprevious": 0, "questionid": q, "questioncategoryid": NULL,
            "includingsubcategories": NULL, "maxmark": "1.0000000",
        }, id=q))

    def cat(cat_id, name, parent, content):
        fields = {
            "name": name, "contextid": 100 + cm, "contextlevel": 70, "contextinstanceid": cm, "info": "",
            "infoformat": 0, "stamp": f"delivery+{NOW}+c{cat_id}", "parent": parent, "sortorder": 0, "idnumber": NULL,
        }
        return el("question_category", [*(el(k, v) for k, v in fields.items()), el("questions", content)], id=cat_id)

    put("questions.xml", el("question_categories", [cat(top, "top", 0, []), cat(category, "Delivery", top, questions)]))

    after = 0x1110  # review options: right after the attempt, later, and once the quiz is closed
    quiz = {
        "name": "Final quiz",
        "intro": f"<p>{count} questions. You pass with {PASS_SHARE:.0%}. After each attempt you see which answers were right, with an explanation.</p>",
        "introformat": 1, "timeopen": 0, "timeclose": 0, "timelimit": 0, "overduehandling": "autosubmit",
        "graceperiod": 0, "preferredbehaviour": "deferredfeedback", "canredoquestions": 0, "attempts_number": 0,
        "attemptonlast": 0, "grademethod": 1, "decimalpoints": 0, "questiondecimalpoints": -1,
        "reviewattempt": 0x11110, "reviewcorrectness": after, "reviewmarks": after, "reviewspecificfeedback": after,
        "reviewgeneralfeedback": after, "reviewrightanswer": 0x10, "reviewoverallfeedback": after,
        "questionsperpage": 5, "navmethod": "free", "shuffleanswers": 1, "sumgrades": f"{count}.00000",
        "grade": f"{count}.00000", "timecreated": NOW, "timemodified": NOW, "password": "", "subnet": "",
        "browsersecurity": "-", "delay1": 0, "delay2": 0, "showuserpicture": 0, "showblocks": 0,
        "completionattemptsexhausted": 0, "completionpass": 1, "completionminattempts": 0, "allowofflineattempts": 0,
    }
    section = el("section", {"firstslot": 1, "heading": "", "shufflequestions": 0}, id=1)
    body = [*(el(k, v) for k, v in quiz.items()), el("question_instances", slots), el("sections", [section]),
            el("feedbacks"), el("overrides"), el("grades"), el("attempts")]
    grade_item = el("grade_item", {
        "categoryid": NULL, "itemname": "Final quiz", "itemtype": "mod", "itemmodule": "quiz", "iteminstance": cm,
        "itemnumber": 0, "iteminfo": NULL, "idnumber": "", "calculation": NULL, "gradetype": 1,
        "grademax": f"{count}.00000", "grademin": "0.00000", "scaleid": NULL, "outcomeid": NULL,
        "gradepass": f"{count * PASS_SHARE:.5f}", "multfactor": "1.00000", "plusfactor": "0.00000",
        "aggregationcoef": "0.00000", "aggregationcoef2": "0.00000", "weightoverride": 0, "sortorder": 2, "display": 0,
        "decimals": NULL, "hidden": 0, "locked": 0, "locktime": 0, "needsupdate": 0, "timecreated": NOW,
        "timemodified": NOW, "grade_grades": "",
    }, id=1)
    refs = [el("grade_itemref", [el("grade_item", {"id": 1})]),
            el("question_categoryref", [el("question_category", {"id": i}) for i in (top, category)])]
    put_activity(cm, "quiz", "Final quiz", section_id, body, refs, grade_item, 0)


def put_course():
    put("course/course.xml", el("course", [
        *(el(k, v) for k, v in {
            "shortname": SHORT, "fullname": TITLE, "idnumber": "", "summary": SUMMARY, "summaryformat": 1,
            "format": "topics", "showgrades": 1, "newsitems": 0, "startdate": NOW, "enddate": 0, "marker": 0,
            "maxbytes": 0, "legacyfiles": 0, "showreports": 0, "visible": 0, "groupmode": 0, "groupmodeforce": 0,
            "defaultgroupingid": 0, "lang": "", "theme": "", "timecreated": NOW, "timemodified": NOW, "requested": 0,
            "showactivitydates": 0, "showcompletionconditions": 1, "enablecompletion": 1, "completionnotify": 0,
        }.items()),
        el("category", {"name": "Miscellaneous", "description": ""}, id=1), el("tags"), el("customfields"),
    ], id=COURSE_ID, contextid=COURSE_CTX))
    put("course/inforef.xml", el("inforef"))
    put("course/enrolments.xml", el("enrolments", {"enrols": ""}))
    put("course/contentbank.xml", el("contents"))
    put_shared("course")
    put("files.xml", el("files", file_rows))
    put("roles.xml", el("roles_definition"))
    put("groups.xml", el("groups", {"groupings": ""}))
    put("scales.xml", el("scales_definition"))
    put("outcomes.xml", el("outcomes_definition"))


def put_manifest():
    def setting(level, name, value, owner=None):
        return el("setting", [el("level", level), *([el(level, owner)] if owner else []), el("name", name), el("value", value)])

    on = {"activities", "files", "filters", "questionbank"}
    names = ("users anonymize role_assignments activities blocks files filters comments badges calendarevents "
             "userscompletion logs grade_histories questionbank groups competencies customfield contentbankcontent "
             "legacyfiles").split()
    settings = [setting("root", "filename", OUT.name), *(setting("root", n, int(n in on)) for n in names)]
    for section_id, _ in sections:
        owner = f"section_{section_id}"
        settings += [setting("section", f"{owner}_included", 1, owner), setting("section", f"{owner}_userinfo", 0, owner)]
    for cm, kind, _, _ in activities:
        owner = f"{kind}_{cm}"
        settings += [setting("activity", f"{owner}_included", 1, owner), setting("activity", f"{owner}_userinfo", 0, owner)]

    detail = el("detail", {"type": "course", "format": "moodle2", "interactive": 1, "mode": 10, "execution": 1,
                           "executiontime": 0}, backup_id=hashlib.md5(str(NOW).encode()).hexdigest())
    contents = [
        el("activities", [el("activity", {"moduleid": cm, "sectionid": s, "modulename": kind, "title": title,
                                          "directory": f"activities/{kind}_{cm}"}) for cm, kind, title, s in activities]),
        el("sections", [el("section", {"sectionid": i, "title": title, "directory": f"sections/section_{i}"})
                        for i, title in sections]),
        el("course", {"courseid": COURSE_ID, "title": SHORT, "directory": "course"}),
    ]
    info = {
        "name": OUT.name, "moodle_version": VERSION, "moodle_release": "3.11", "backup_version": VERSION,
        "backup_release": "3.11", "backup_date": NOW, "mnet_remoteusers": 0, "include_files": 1,
        "include_file_references_to_external_content": 0, "original_wwwroot": "https://delivery.invalid",
        "original_site_identifier_hash": hashlib.md5(b"delivery").hexdigest(), "original_course_id": COURSE_ID,
        "original_course_format": "topics", "original_course_fullname": TITLE, "original_course_shortname": SHORT,
        "original_course_startdate": NOW, "original_course_enddate": 0, "original_course_contextid": COURSE_CTX,
        "original_system_contextid": SYSTEM_CTX,
    }
    put("moodle_backup.xml", el("moodle_backup", [el("information", [
        *(el(k, v) for k, v in info.items()), el("details", [detail]), el("contents", contents), el("settings", settings),
    ])]))


def check():
    """Fails the build if the archive is inconsistent. It does not replace a restore in a real Moodle."""
    with zipfile.ZipFile(OUT) as z:
        assert z.testzip() is None
        names = set(z.namelist())
        xml = {n: ET.fromstring(z.read(n)) for n in names if n.endswith(".xml")}
        for d in xml["moodle_backup.xml"].iter("directory"):
            assert f"{d.text}/inforef.xml" in names, d.text
        stored = set()
        for f in xml["files.xml"]:
            sha = f.findtext("contenthash")
            assert hashlib.sha1(z.read(f"files/{sha[:2]}/{sha}")).hexdigest() == sha
            stored.add((f.findtext("contextid"), f.findtext("filename")))
        used = set()
        for root in xml.values():
            for page in root.iter("page"):
                html = page.findtext("content")
                if html is not None:  # quiz slots have a <page> number too
                    ET.fromstring(f"<div>{html}</div>")  # balanced tags
                    used |= {(root.get("contextid"), n) for n in re.findall(r"@@PLUGINFILE@@/([^\"]+)", html)}
        assert used and used == stored, used ^ stored
        ids = [q.get("id") for q in xml["questions.xml"].iter("question")]
        quiz = next(r for n, r in xml.items() if n.endswith("/quiz.xml"))
        assert [s.findtext("questionid") for s in quiz.iter("question_instance")] == ids
        for q in xml["questions.xml"].iter("question"):
            answers = [a.findtext("answertext") for a in q.iter("answer")]
            assert len(answers) == len(set(answers)) == 4, q.findtext("name")
            assert sum(float(a.findtext("fraction")) for a in q.iter("answer")) == 1


def main():
    put_section(1, "Welcome", SUMMARY, [])
    cm = 0
    for section_id, (title, summary, pages) in enumerate(SECTIONS, 2):
        first = cm + 1
        for page_title, html in pages:
            cm += 1
            put_page(cm, page_title, html, section_id)
        put_section(section_id, title, summary, range(first, cm + 1))
    cm += 1
    put_quiz(cm, len(SECTIONS) + 2)
    put_section(len(SECTIONS) + 2, *QUIZ_SECTION, [cm])
    put_course()
    put_manifest()
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        for path, data in files.items():
            z.writestr(path, data)
    check()
    print(f"{OUT}: {len(sections)} sections, {cm - 1} pages, {len(QUESTIONS)} questions, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
