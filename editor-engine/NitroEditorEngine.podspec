require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "NitroEditorEngine"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported, :visionos => 1.0 }
  s.source       = { :git => "https://github.com/margelo/nitro.git", :tag => "#{s.version}" }

  s.source_files = [
    # Implementation (Swift)
    "ios/**/*.{swift}",
    # Autolinking/Registration (Objective-C++)
    "ios/**/*.{m,mm}",
    # Implementation (C++ objects)
    "cpp/**/*.{hpp,cpp}",
    # Tree-sitter core
    "cpp/tree-sitter/src/lib.c",
    "cpp/tree-sitter/src/**/*.h",
    "cpp/tree-sitter/include/**/*.h",
    # Tree-sitter parsers
    "cpp/parsers/**/*.c",
    "cpp/parsers/**/*.h",
  ]

  s.pod_target_xcconfig = {
    'HEADER_SEARCH_PATHS' => '"${PODS_TARGET_SRCROOT}/cpp/tree-sitter/include"',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'GCC_OPTIMIZATION_LEVEL' => '2',
  }

  load 'nitrogen/generated/ios/NitroEditorEngine+autolinking.rb'
  add_nitrogen_files(s)

  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  install_modules_dependencies(s)
end
