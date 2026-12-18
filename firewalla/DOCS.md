# Firewalla

Beta release for testing only.

## Network page

The add-on adds a Firewalla page to the Home Assistant sidebar showing the
network as Firewalla sees it: the Firewalla box, then each Firewalla switch and
AP with the devices connected through it, grouped by Wi-Fi network, with each
wired device's port and each Wi-Fi device's signal. It refreshes every poll
interval, and can be searched and filtered by Firewalla device group.

The layout comes from Firewalla's own APs and switches. Without them, every
device is listed under "Not connected to a Firewalla AP or switch".

To work on the page without Home Assistant, run the add-on locally with the
box's keys and saved login in this directory:

```sh
DEBUG_LOCAL=true VIEW_PORT=8099 node app.js
```

and open http://localhost:8099.
