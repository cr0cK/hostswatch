# Changelog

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
