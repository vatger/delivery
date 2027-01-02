import { Button } from '@/components/ui/button';

export function LoginScreen({ provider }: { provider: string }) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-6">
      <div className="text-center">
        <h1 className="font-mono text-2xl font-semibold tracking-wider">Delivery</h1>
        <p className="mt-2 text-sm text-muted-foreground">Log in with your {provider} account to see the flight list.</p>
      </div>
      <Button asChild size="lg">
        <a href="/auth/login">Login with {provider}</a>
      </Button>
      <div className="flex gap-4 text-sm text-muted-foreground">
        <a href="/docs/setup" className="underline hover:text-foreground">
          How to set up
        </a>
        <a href="/tutorial" className="underline hover:text-foreground">
          Try the tutorial
        </a>
      </div>
    </div>
  );
}
