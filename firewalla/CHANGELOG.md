## [6.10.0] - 2026-12-23

### Added

- show the Firewalla rules on each device on the network page: click a device for its isolation, its own rules, its groups' rules, the rules on others that reach it and the rules on every device, with how often and when each last matched
- count each device's own and group rules beside its groups on the network page, with an Own rules filter for devices with a rule set on the device itself

## [6.9.1] - 2026-12-21

### Changed

- describe an outlined port as "linked, currently inactive" on hover on the network page

## [6.9.0] - 2026-12-19

### Added

- tag devices Firewalla first found in the last 10 minutes as new on the network page, with a New filter that shows while there are any

## [6.8.0] - 2026-12-19

### Added

- remember the network page's search in each browser or phone, alongside the filters

### Changed

- refresh the network page as soon as it is shown again, rather than at its next scheduled fetch

## [6.7.0] - 2026-12-19

### Added

- show the Ethernet ports of the box, each switch and each AP on the network page: which have a device Firewalla knows, a live link with none it knows, or nothing, and which is the uplink, with the port, speed and what is on it on hover

## [6.6.0] - 2026-12-19

### Added

- show on each network page filter how many devices it would show alongside the other filters and the search
- add an All filter, counting the devices shown and clearing every filter and the search, and a Not connected filter beside Wired and Wi-Fi

### Changed

- remove the device counts from the top right of the network page, which the filter counts replace

## [6.5.0] - 2026-12-18

### Changed

- give the network page's group filters a row of their own, wrapping as groups are added, and move the device counts to the right of the search and other filters

## [6.4.1] - 2026-12-18

### Fixed

- stop the deprecation warning for `bashio::addon.ingress_port` at start

## [6.4.0] - 2026-12-18

### Added

- remember the network page's filter selections in each browser or phone

### Changed

- describe the network page's device details and filters in the add-on's documentation

## [6.3.0] - 2026-12-18

### Added

- add Wired and Wi-Fi filters to the network page

### Changed

- remove the network page's All and Any address filter buttons: with no filter pressed every device shows, and clicking a pressed filter turns it off

## [6.2.0] - 2026-12-18

### Added

- add a weak signal filter to the network page, showing only Wi-Fi devices at -70 dBm or weaker

## [6.1.0] - 2026-12-18

### Changed

- colour Wi-Fi signal on the network page as the Firewalla app does: green stronger than -70 dBm, amber down to -85, red below

## [6.0.0] - 2026-12-18

### Changed

- always show the network page's list of devices not connected to a Firewalla AP or switch, rather than behind a toggle
- show a wired device's port on the right of its row, where a Wi-Fi device shows its signal, and wrap long device names instead of cutting them off
- let the network page's group filter take several groups at once, showing devices in any of them

## [5.2.0] - 2026-12-18

### Changed

- sort the network page's list of devices not connected to a Firewalla AP or switch by last seen, most recent first, filling down each column

## [5.1.0] - 2026-12-18

### Added

- show each device's MAC, static or dynamic address and when it was last active on the network page, and add a filter for static or dynamic addresses

### Changed

- show Wi-Fi signal on the network page as its dBm value instead of bars, and move the update time to the bottom of the page

## [5.0.0] - 2026-12-18

### Added

- add a Firewalla network page to the Home Assistant sidebar: the Firewalla box, switches and APs with the devices connected through each, grouped by Wi-Fi network, with ports, signal strength, device groups and device type icons, searchable and refreshed every poll

## [4.6.0] - 2026-12-18

### Added

- add the `hide_devices_without_ip` option, on by default, to leave out devices Firewalla has no IP address for and remove their sensors from Home Assistant

### Fixed

- log removed devices not seen since the add-on started by their sensor ID instead of as `undefined`

## [4.5.0] - 2026-12-18

### Added

- add `groups` and `device_type` device attributes: the Firewalla device groups each device is in, and the type Firewalla detected for it

## [4.4.1] - 2026-10-25

### Fixed

- skip the speedtest sensors when Firewalla returns no speedtest result, instead of logging a TypeError

## [4.4.0] - 2026-10-22

### Added

- add `connection` and `port` device attributes: the Firewalla AP or switch each device connects through, and the port it is wired into
- set `ap` for devices wired into an AP

## [4.3.2] - 2026-10-21

### Changed

- use the `ENV key=value` form in the Dockerfile

## [4.3.1] - 2026-10-21

### Fixed

- log failed Home Assistant sensor updates as one line per poll instead of a stack trace per device
- retry speedtest sensor updates that failed

## [4.3.0] - 2026-10-21

### Changed

- save the Firewalla login and reuse it, so polling no longer needs the internet once logged in

## [4.2.0] - 2026-10-21

### Changed

- name devices by their Bonjour name, as the Firewalla app does, before their DHCP hostname

## [4.1.0] - 2026-09-25

### Fixed

- use the rotated encryption key after a Firewalla box rekey
- log which Firewalla call failed and why, instead of `{}`

## [4.0.0] - 2026-07-16

### Changed

- use full mac address in HA entity name

## [3.1.0] - 2026-07-11

### Changed

- rename AP key

## [3.0.0] - 2026-07-11

### Added

- add device Wifi information

## [2.6.0] - 2026-01-16

### Fixed

- handle missing ip address

## [2.5.0] - 2026-01-16

### Fixed

- only remove devices with no name and no ip address

## [2.4.1] - 2026-01-16

### Fixed

- keep/use supervisor token for HA calls

## [2.4.0] - 2026-01-16

### Added

- remove devices with no names or ip address

## [2.3.2] - 2025-11-25

### Fixed

- log device count without erroring

## [2.3.1] - 2025-11-25

### Fixed

- log device count properly

## [2.3.0] - 2025-11-25

### Changed

- change log levels
- only log device count when it changes

## [2.2.0] - 2025-11-25

### Added

- log adding and removing of known devices

## [2.1.1] - 2025-11-25

### Fixed

- pass token to api call

## [2.1.0] - 2025-11-25

### Fixed

- homeassistant supervisor API does not allow for DELETES, use rest API

## [2.0.0] - 2025-11-24

### Changed

- keep homeassistant Firewalla detected devices in sync with Firewalla devices scan

## [1.8.0] - 2024-12-20

### Changed

- new timestamp format

## [1.7.0] - 2024-12-20

### Added

- state class for speedtest sensors

## [1.6.0] - 2024-12-20

### Added

- device class for speedtest sensors

## [1.5.0] - 2024-12-20

### Added

- Add friendly names

## [1.4.0] - 2024-12-20

### Changed

- Speedtest results ids

## [1.3.0] - 2024-12-20

### Added

- Speedtest results

## [1.2.0] - 2024-12-08

### Added

- Catch erros talking to firewalla

## [1.1.0] - 2024-12-05

### Changed

- Set device class as timestamp

## [1.0.0] - 2024-11-29

### Changed

- Switch to a sensor per device

## [0.12.0] - 2024-11-29

### Changed

- Experiment with short keys

## [0.11.0] - 2024-11-28

### Changed

- Shorten key props to avoid attribute byte size restriction in HA

## [0.10.0] - 2024-11-28

### Fixed

- Missing debug flag

## [0.9.0] - 2024-11-28

### Changed

- Use static ip if set
- local debug option

## [0.4.0] - 2024-11-27

### Changed

- Run on host network

## [0.3.0] - 2024-11-27

### Fixed

- Fix key string import

## [0.2.0] - 2024-11-27

### Fixed

- Flexible config options

## [0.1.0] - 2024-11-27

### Added

- beta release
