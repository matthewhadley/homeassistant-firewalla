# Firewalla

Beta release for testing only.

## Network page

The add-on adds a Firewalla page to the Home Assistant sidebar showing the
network as Firewalla sees it: the Firewalla box, then each Firewalla switch and
AP with the devices connected through it, grouped by Wi-Fi network. Each
device shows its IP and whether that is static or dynamic, its MAC, its switch
port or Wi-Fi signal, and when it was last active. The page refreshes every
poll interval.

The box, each switch and each AP also show their Ethernet ports, with the
port, link speed and what is on it on hover:

- filled: a device Firewalla knows
- outlined: a live link with no device Firewalla knows, such as an unmanaged
  switch or a device in standby
- dashed: free
- grey: the uplink, or the box's internet port (WAN)

Search by name, IP, MAC or vendor, and filter by:

- Firewalla device group, any number at once
- static or dynamic address
- wired, Wi-Fi or not connected through a Firewalla AP or switch
- weak signal: Wi-Fi devices at -70 dBm or weaker, which the Firewalla app
  doesn't call good
- own rules: devices with a Firewalla rule set on the device itself, not only
  on its group
- new: devices Firewalla first found in the last 10 minutes, which are also
  tagged "new"; the filter shows only while there are any

With no filter pressed every device shows, and the filters combine. Each
filter shows how many devices it would show alongside the others and the
search; All shows how many are showing, and clears every filter and the
search. Each browser or phone remembers its own filter selections and search.

The shield on a device counts the Firewalla rules set on it and on its groups,
and is blue when any is its own. Click a device for the rules themselves, each
with how often and when it last matched:

- whether the device or its group is isolated from other local devices
- rules on the device, then on its groups
- rules on other devices and groups that name it or its group, such as one
  allowing another device to reach it
- rules on every device

Only rules in force are listed, not paused ones, and the page doesn't work out
which one wins where they conflict. It shows rules but can't change them.

The layout comes from Firewalla's own APs and switches. Without them, every
device is listed under "Not connected to a Firewalla AP or switch".

To work on the page without Home Assistant, run the add-on locally with the
box's keys and saved login in this directory:

```sh
DEBUG_LOCAL=true VIEW_PORT=8099 node app.js
```

and open http://localhost:8099.
