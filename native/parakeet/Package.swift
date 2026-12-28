// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "consilium-parakeet",
  platforms: [.macOS(.v14)],
  dependencies: [.package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.8", traits: [])],
  targets: [.executableTarget(name: "consilium-parakeet", dependencies: [.product(name: "FluidAudio", package: "FluidAudio")])]
)
