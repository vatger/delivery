# Build with MSVC, 32-bit (ES plugins are x86): cmake -A Win32 -B build && cmake --build build --config Release
cmake_minimum_required(VERSION 3.15)
project(DeliveryPlugin CXX)
add_library(DeliveryPlugin SHARED DeliveryPlugin.cpp)
# the name controllers load and see in EuroScope
set_target_properties(DeliveryPlugin PROPERTIES OUTPUT_NAME vDEL)
target_compile_features(DeliveryPlugin PRIVATE cxx_std_17)
target_include_directories(DeliveryPlugin PRIVATE ../docs)
target_link_directories(DeliveryPlugin PRIVATE ../docs)
