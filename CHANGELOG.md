# Changelog

## [0.2.2](https://github.com/cr0cK/hostswatch/compare/v0.2.1...v0.2.2) (2026-12-20)


### Fixed

* skip the chip fit when the panel box is gone at Shell exit ([#69](https://github.com/cr0cK/hostswatch/issues/69)) ([174f6cd](https://github.com/cr0cK/hostswatch/commit/174f6cd619399166cc746dcfbb3ec1467d17f6e6))

## [0.2.1](https://github.com/cr0cK/hostswatch/compare/v0.2.0...v0.2.1) (2026-12-09)


### Fixed

* keep a focused action in view when the status row shrinks the device list ([#58](https://github.com/cr0cK/hostswatch/issues/58)) ([25e417a](https://github.com/cr0cK/hostswatch/commit/25e417a86be259733c122ae1cfb41e66d14b5e14))
* report a target queued for a free slot as sampling ([#54](https://github.com/cr0cK/hostswatch/issues/54)) ([3509fcc](https://github.com/cr0cK/hostswatch/commit/3509fcc59dafeeed7b46ddbb6e98f859c487b698))
* scroll the list to the row the keyboard reached, not the one a hover took ([#61](https://github.com/cr0cK/hostswatch/issues/61)) ([3c95879](https://github.com/cr0cK/hostswatch/commit/3c95879d649b3876c251e4064a15a1e52038ae65))

## [0.2.0](https://github.com/cr0cK/hostswatch/compare/v0.1.1...v0.2.0) (2026-12-08)


### Added

* pin from a device's details, with an action line and a "this device" tag ([#34](https://github.com/cr0cK/hostswatch/issues/34)) ([132aa5b](https://github.com/cr0cK/hostswatch/commit/132aa5bbdfb9e426a181b47d2063306259c50265))
* watch devices declared by their ssh name, outside Tailscale ([#40](https://github.com/cr0cK/hostswatch/issues/40)) ([26a24ca](https://github.com/cr0cK/hostswatch/commit/26a24caef251a63c31ac0952a8a54b6af1acf61d))


### Fixed

* keep a focused action in view when the content above it changes height ([#51](https://github.com/cr0cK/hostswatch/issues/51)) ([29ef7f2](https://github.com/cr0cK/hostswatch/commit/29ef7f246f2e2779e200c9007388d1ae9401d2d3))
* scroll the device list to a row reached with Up or Down ([#45](https://github.com/cr0cK/hostswatch/issues/45)) ([0eb043a](https://github.com/cr0cK/hostswatch/commit/0eb043a36de8c498cf89ae0751e095a4841d2ea8))
* start a queued renamed device once when a departed one frees its slot ([#53](https://github.com/cr0cK/hostswatch/issues/53)) ([a05b444](https://github.com/cr0cK/hostswatch/commit/a05b4443e7d228c168355c8ef9813609941b3d3e))
* start the SSH stream with an empty line so a login banner cannot hide the first sample ([#43](https://github.com/cr0cK/hostswatch/issues/43)) ([42f3335](https://github.com/cr0cK/hostswatch/commit/42f33354a0714ab5c9a4eaa39eea8e6a991c4acd))

## [0.1.1](https://github.com/cr0cK/hostswatch/compare/v0.1.0...v0.1.1) (2026-12-07)


### Fixed

* check every ps line before sort and head cut the list ([#25](https://github.com/cr0cK/hostswatch/issues/25)) ([5dd7197](https://github.com/cr0cK/hostswatch/commit/5dd71977a7612dfa05da04777310c7bcc74cfe3c))
* kill a ps or df that ignores SIGTERM one second after its timeout ([#28](https://github.com/cr0cK/hostswatch/issues/28)) ([0d78d34](https://github.com/cr0cK/hostswatch/commit/0d78d34624c3792c16d9628fefbb75317d317da4))
* sample again at once when the menu opens during a sample without processes ([#27](https://github.com/cr0cK/hostswatch/issues/27)) ([108dbeb](https://github.com/cr0cK/hostswatch/commit/108dbebcd4f88e49cdba4a7dd9ed5cb18b200ff2))

## 0.1.0 (2026-12-07)


### Added

* open htop on a device in a terminal from the menu ([#19](https://github.com/cr0cK/hostswatch/issues/19)) ([16c1f5e](https://github.com/cr0cK/hostswatch/commit/16c1f5ebaf314cb1a1bb0a050de03a35f8ef4ff3))
* pin devices from a button on their row, bold the detail numbers, align the disk lines ([#9](https://github.com/cr0cK/hostswatch/issues/9)) ([6abf804](https://github.com/cr0cK/hostswatch/commit/6abf804aaad0b30b167693d8013124dab999cbee))
* show the top 3 processes by memory in each device's details ([#17](https://github.com/cr0cK/hostswatch/issues/17)) ([cf00f32](https://github.com/cr0cK/hostswatch/commit/cf00f328ba49b9c71fa1a525e743ecbfb7c801d6))
* show this device's memory, CPU, disk, and network in the top bar ([#4](https://github.com/cr0cK/hostswatch/issues/4)) ([88a5c62](https://github.com/cr0cK/hostswatch/commit/88a5c62b84427950e377afd6c64d6e8843d0e4cd))
* watch the Linux devices of the tailnet over SSH and pin them to the top bar ([#5](https://github.com/cr0cK/hostswatch/issues/5)) ([9a506fe](https://github.com/cr0cK/hostswatch/commit/9a506feca9e5ac49abcf490209a72a7a6eebcce2))


### Performance

* stream remote samples over one SSH process and read this device without spawning ([#12](https://github.com/cr0cK/hostswatch/issues/12)) ([9e84dfb](https://github.com/cr0cK/hostswatch/commit/9e84dfbe447677fdc7d90f074ba26a25a0eea36f))
