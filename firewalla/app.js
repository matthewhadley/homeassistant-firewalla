import {
  SecureUtil,
  FWCmdMessage,
  FWGetMessage,
  FWGroup,
  FWGroupApi,
  FWInitMessage,
  HostService,
  NetworkService,
} from "node-firewalla";
import dayjs from "dayjs";
import fetch from "node-fetch";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";

const FIREWALLA_VERSION = process.env.FIREWALLA_VERSION || "dev";
const FIREWALLA_IP = process.env.FIREWALLA_IP || "192.168.1.1";
const FIREWALLA_PUBLIC_KEY_STRING = (
  process.env.FIREWALLA_PUBLIC_KEY_STRING || ""
).replace(
  /(?<=-----BEGIN PUBLIC KEY-----)([\s\S]*?)(?=-----END PUBLIC KEY-----)/,
  (match) => match.replace(/\s+/g, "\n"),
);
const FIREWALLA_PRIVATE_KEY_STRING = (
  process.env.FIREWALLA_PRIVATE_KEY_STRING || ""
).replace(
  /(?<=-----BEGIN PRIVATE KEY-----)([\s\S]*?)(?=-----END PRIVATE KEY-----)/,
  (match) => match.replace(/\s+/g, "\n"),
);
const HA_TOKEN = process.env.HA_TOKEN || process.env.FIREWALLA_HA_TOKEN;
const FIREWALLA_INTERVAL =
  (parseInt(process.env.FIREWALLA_INTERVAL) || 60) * 1000;
// On unless set to false, so an install from before the option hides them too.
const HIDE_DEVICES_WITHOUT_IP =
  process.env.FIREWALLA_HIDE_DEVICES_WITHOUT_IP !== "false";
const SUPERVISOR_TOKEN = process.env.SUPERVISOR_TOKEN;
const DEBUG_LOCAL = process.env.DEBUG_LOCAL === "true";
const DEBUG = process.env.FIREWALLA_DEBUG === "true";
const HA_URL = process.env.HA_URL || "http://supervisor/core";
const GROUP_PATH = DEBUG_LOCAL ? "group.json" : "/data/group.json";
// The network page: served through Home Assistant's ingress on the port the
// Supervisor assigns, or running locally on VIEW_PORT, to this machine only.
const INGRESS_PORT = parseInt(process.env.FIREWALLA_INGRESS_PORT) || null;
const VIEW_PORT = DEBUG_LOCAL ? parseInt(process.env.VIEW_PORT) || null : null;
// Ingress requests come from the Supervisor. The add-on is on the host
// network, so the port is also reachable from the LAN and anything else is
// refused.
const SUPERVISOR_ADDRESS = "172.30.32.2";
let knownDevices = {};

function formatMessage(message) {
  if (message instanceof Error) {
    let formatted = message.stack
      .replace(/^Error: /, "")
      .replaceAll("\n    ", " ");
    if (message.cause !== undefined) {
      formatted += ` Caused by: ${formatMessage(message.cause)}`;
    }
    return formatted;
  } else if (typeof message === "object") {
    return JSON.stringify(message);
  } else {
    return message;
  }
}

const logger = function (level, ...messages) {
  let timestamp = dayjs().format("YYYY-MM-DD HH:mm:ss");

  let combinedMessage = messages.map(formatMessage).join(" ");

  console.log(`[${timestamp}] ${level}: ${combinedMessage}`);
};

logger.info = function (...messages) {
  logger("INFO", ...messages);
};
logger.warn = function (...messages) {
  logger("WARN", ...messages);
};
logger.error = function (...messages) {
  logger("ERROR", ...messages);
};
logger.debug = function (...messages) {
  if (DEBUG) {
    logger("DEBUG", ...messages);
  }
};

if (!DEBUG_LOCAL) {
  logger.info(`Firewalla ${FIREWALLA_VERSION}`);
}

let haDeleteBaseUrl;

function normalizeMac(mac) {
  return typeof mac === "string" ? mac.toUpperCase() : null;
}

function formatMac(bytes) {
  return bytes
    .map((byte) => byte.toString(16).padStart(2, "0").toUpperCase())
    .join(":");
}

function getHostName(host) {
  return host.name || host.bname || host.dhcpName || host.localDomain || null;
}

// "static" for an address reserved in Firewalla, otherwise "dynamic".
function getHostDhcp(host) {
  return (
    Object.values(host.policy?.ipAllocation?.allocations || {})[0]?.type ||
    "dynamic"
  );
}

function getHostIp(host) {
  return (
    host.ip ||
    (host.policy?.ipAllocation?.allocations
      ? Object.values(host.policy.ipAllocation.allocations)[0]?.ipv4
      : null) ||
    null
  );
}

function buildAccessPointNameByBssid(hosts) {
  return hosts.reduce((accessPoints, host) => {
    if (host.macVendor !== "FIREWALLA INC" || host.staInfo) {
      return accessPoints;
    }

    const name = getHostName(host);
    const mac = normalizeMac(host.mac);
    if (!name || !mac) {
      return accessPoints;
    }

    const bytes = mac.split(":").map((byte) => parseInt(byte, 16));
    if (bytes.length !== 6 || bytes.some((byte) => Number.isNaN(byte))) {
      return accessPoints;
    }

    [2, 3, 4].forEach((offset) => {
      const candidate = [...bytes];
      candidate[5] = (candidate[5] + offset) & 0xff;
      accessPoints[formatMac(candidate)] = name;
    });

    const localAdminCandidate = [...bytes];
    localAdminCandidate[0] = localAdminCandidate[0] ^ 0x06;
    localAdminCandidate[5] = (localAdminCandidate[5] + 4) & 0xff;
    accessPoints[formatMac(localAdminCandidate)] = name;

    return accessPoints;
  }, {});
}

function getStaInfo(host, accessPointNameByBssid = {}) {
  const staInfo = host.StaInfo || host.staInfo || host.stainfo || {};
  const bssid = normalizeMac(staInfo.bssid || staInfo.BSSID);

  return {
    ssid: staInfo.ssid || staInfo.SSID || "-",
    rssi: staInfo.rssi ?? staInfo.RSSI ?? "-",
    bssid: bssid || "-",
    ap: accessPointNameByBssid[bssid] || "-",
  };
}

// Map the MAC of each online device, AP and switch to the Firewalla AP or
// switch it connects through, from the AP controller's tree of the network
// (box, switches, APs, devices). A device wired into an AP's own port has that
// AP.
function buildUplinkByMac(tree) {
  const uplinks = {};
  const visit = (node) => {
    for (const child of node.children || []) {
      const mac = normalizeMac(child.mac);
      if (mac && node.type !== "box") {
        uplinks[mac] = {
          type: node.type,
          name: node.name || node.mac,
          port: child.connectionType === "wired" ? child.parent_port : null,
        };
      }
      visit(child);
    }
  };
  (Array.isArray(tree) ? tree : []).forEach(visit);
  return uplinks;
}

/**
 * Determine the correct Home Assistant Core base URL to use for DELETE calls.
 * As supervisor API does not have a DELETE method for sensors
 *
 * Preference order:
 * 1. If HA_URL is set and is not the supervisor core proxy, use that.
 * 2. Ask the Supervisor for Home Assistant info (ip_address, port) and build a URL.
 * 3. Fall back to http://homeassistant:8123
 */
async function getHaDeleteBaseUrl() {
  // If HA_URL is explicitly set to a non-supervisor URL, use that directly.
  if (process.env.HA_URL && !process.env.HA_URL.includes("supervisor/core")) {
    haDeleteBaseUrl = process.env.HA_URL;
    logger.debug(`Using configured HA_URL for deletes: ${haDeleteBaseUrl}`);
    return haDeleteBaseUrl;
  }

  // Try to discover Core location via Supervisor API
  try {
    const infoResponse = await fetch("http://supervisor/homeassistant/info", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${SUPERVISOR_TOKEN}`,
        "Content-Type": "application/json",
      },
    });

    if (infoResponse.ok) {
      const info = await infoResponse.json();
      const data = info.data || {};
      const ip = data.ip_address || "homeassistant";
      const port = data.port || 8123;
      haDeleteBaseUrl = `http://${ip}:${port}`;
      logger.debug(
        `Using Home Assistant Core URL for deletes from supervisor info: ${haDeleteBaseUrl}`,
      );
      return haDeleteBaseUrl;
    } else {
      logger.warn(
        "Failed to fetch Home Assistant info from supervisor",
        infoResponse.status,
        infoResponse.statusText,
      );
    }
  } catch (error) {
    logger.warn(
      "Error while fetching Home Assistant info from supervisor",
      error,
    );
  }

  // Fallback if supervisor-based discovery fails
  haDeleteBaseUrl = "http://homeassistant:8123";
  logger.info(
    `Falling back to default Home Assistant Core URL for deletes: ${haDeleteBaseUrl}`,
  );
  return haDeleteBaseUrl;
}

if (!DEBUG_LOCAL) {
  haDeleteBaseUrl = await getHaDeleteBaseUrl();
}

// Return an array of entity_ids for all sensor.firewalla_network_device_* in Home Assistant
async function getHomeAssistantFirewallaNetworkDevices() {
  try {
    const response = await fetch(`${HA_URL}/api/states`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${SUPERVISOR_TOKEN}`,
        "Content-Type": "application/json",
      },
    });
    if (!response.ok) {
      logger.warn(
        "Failed to fetch Home Assistant states for Firewalla devices",
        response.status,
        response.statusText,
      );
      return [];
    }

    const states = await response.json();

    return states
      .filter(
        (s) =>
          s.entity_id &&
          s.entity_id.startsWith("sensor.firewalla_network_device_"),
      )
      .map((s) => s.entity_id.replace(/^sensor\./, ""));
  } catch (error) {
    logger.error(
      "Error while fetching Home Assistant Firewalla network devices",
      error,
    );
    return [];
  }
}

// Cleanup Firewalla device sensors in Home Assistant.
// If keepEntityIds is empty (or omitted), all Firewalla sensors will be deleted.
// Otherwise, only sensors not in keepEntityIds will be deleted.
async function cleanupFirewallaDevices(keepEntityIds = []) {
  try {
    const haEntityIds = await getHomeAssistantFirewallaNetworkDevices();

    const keepSet = new Set(keepEntityIds);

    const toDelete =
      keepEntityIds.length === 0
        ? haEntityIds
        : haEntityIds.filter((id) => !keepSet.has(id));

    for (const id of toDelete) {
      const deleteResponse = await fetch(
        `${haDeleteBaseUrl}/api/states/sensor.${encodeURIComponent(id)}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${HA_TOKEN}`,
            "Content-Type": "application/json",
          },
        },
      );

      if (!deleteResponse.ok) {
        logger.warn(
          `Failed to delete Firewalla sensor ${id}`,
          deleteResponse.status,
          deleteResponse.statusText,
        );
      } else {
        if (keepEntityIds.length !== 0) {
          logger.info(`Removed device ${knownDevices[id] || id}`);
          delete knownDevices[id];
        }
      }
    }
  } catch (error) {
    logger.error("Error during Firewalla device cleanup", error);
  }
}

// Map tag IDs to names. An ID with no known name stands for itself, so a
// failed name lookup doesn't make a device look as if it had no tags.
function tagNames(ids, nameById) {
  return (Array.isArray(ids) ? ids : []).map(
    (id) => nameById[id] || String(id),
  );
}

function processHosts(
  data,
  { uplinkByMac = {}, groupNameById = {}, deviceTypeById = {} } = {},
) {
  // console.log(JSON.stringify(data, 0, 2));
  const accessPointNameByBssid = buildAccessPointNameByBssid(data.hosts);

  return data.hosts
    .map((host) => {
      // Extract and transform properties
      const ipRaw = getHostIp(host);
      const ip = ipRaw || "-";
      const MAC = host.mac || null;
      const vendor = host.macVendor || null;
      const name = getHostName(host);
      const { ssid, rssi, bssid, ap } = getStaInfo(
        host,
        accessPointNameByBssid,
      );
      const uplink = uplinkByMac[normalizeMac(MAC)];
      const groups = tagNames(host.policy?.tags ?? host.tags, groupNameById);
      const deviceTypes = tagNames(
        host.policy?.deviceTags ?? host.deviceTags,
        deviceTypeById,
      );
      if (!ipRaw && (HIDE_DEVICES_WITHOUT_IP || !name)) {
        return null;
      }

      // Generate id from full MAC address
      const id = MAC
        ? "firewalla_network_device_" + MAC.replace(/:/g, "").toLowerCase()
        : null;

      // Extract lastActive and firstFound, flooring the values
      const state = dayjs(Math.floor(host.lastActive) * 1000).format(
        "YYYY-MM-DDTHH:mm:ss",
      );

      const found = dayjs(Math.floor(host.firstFound) * 1000).format(
        "YYYY-MM-DDTHH:mm:ss",
      );

      // Extract ipAllocationType
      const DHCP = getHostDhcp(host);

      return {
        state,
        id,
        device_class: "timestamp",
        attributes: {
          icon: "mdi:ip-network",
          friendly_name: name,
          ip,
          MAC,
          vendor,
          found,
          DHCP,
          ssid,
          rssi,
          bssid,
          ap: uplink?.type === "ap" ? uplink.name : ap,
          connection: uplink?.name || ap,
          port: uplink?.port || "-",
          groups,
          device_type: deviceTypes.join(", ") || "-",
        },
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      // Sort by IP address numerically
      const parseIP = (ip) =>
        typeof ip === "string" && ip !== "-"
          ? ip.split(".").map((num) => parseInt(num, 10))
          : null;
      const ipA = parseIP(a.attributes.ip);
      const ipB = parseIP(b.attributes.ip);

      if (!ipA && !ipB) {
        return 0;
      }
      if (!ipA) {
        return 1;
      }
      if (!ipB) {
        return -1;
      }

      for (let i = 0; i < 4; i++) {
        if (ipA[i] !== ipB[i]) {
          return ipA[i] - ipB[i];
        }
      }
      return 0;
    });
}

// Returns null once the sensor is updated, otherwise why it wasn't.
async function updateHA(data) {
  try {
    const response = await fetch(`${HA_URL}/api/states/sensor.${data.id}`, {
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        Authorization: `Bearer ${SUPERVISOR_TOKEN}`,
        "Content-Type": "application/json",
      },
    });
    return response.ok
      ? null
      : `HTTP ${response.status} ${response.statusText}`;
  } catch (error) {
    // The code (ECONNREFUSED) rather than the message, which names each
    // sensor's URL and so would not collapse into one reason below.
    return error.code || error.message;
  }
}

// Update all the sensors and log any failures as one line, since Home
// Assistant being unreachable fails every one of them the same way. Returns
// whether all of them were updated. Running locally, print them instead.
async function updateSensors(sensors) {
  if (DEBUG_LOCAL) {
    console.log(JSON.stringify(sensors, 0, 2));
    return true;
  }

  const failures = (await Promise.all(sensors.map(updateHA))).filter(Boolean);
  if (failures.length) {
    logger.error(
      `Failed to update ${failures.length} of ${sensors.length} sensors in Home Assistant: ${[...new Set(failures)].join(", ")}`,
    );
  }
  return failures.length === 0;
}

let speedTestTimestampLast;

// node-firewalla throws whatever the box or cloud returned, often a bare
// object that logs as {}, so wrap it in an Error naming the call that failed.
async function firewallaCall(description, fn) {
  try {
    return await fn();
  } catch (error) {
    let detail;
    if (error instanceof Error) {
      detail = error.message;
    } else if (
      error &&
      typeof error === "object" &&
      Object.keys(error).length === 0
    ) {
      detail =
        "box rejected the request without details (usually it could not decrypt it, e.g. a key mismatch)";
    } else {
      detail = typeof error === "string" ? error : JSON.stringify(error);
    }
    throw new Error(`Firewalla ${description} failed: ${detail}`, {
      cause: error,
    });
  }
}

// A box that cannot decrypt a request answers with an error that reaches here
// as a plain object with no response code. Anything else (an Error from the
// network, a string while the box starts up, a response carrying a code) says
// nothing about the key.
function isKeyRejection(error) {
  return (
    error !== null &&
    typeof error === "object" &&
    !(error instanceof Error) &&
    !("code" in error)
  );
}

if (DEBUG_LOCAL) {
  SecureUtil.importKeyPair("etp.public.pem", "etp.private.pem");
} else {
  SecureUtil.importKeyPairFromString(
    FIREWALLA_PUBLIC_KEY_STRING,
    FIREWALLA_PRIVATE_KEY_STRING,
  );
}

// The box checks only that a request decrypts with the group key, not the
// cloud login token, so the group from a login is kept in memory and saved to
// GROUP_PATH. The cloud login happens only when there is no usable saved
// group or the box rejects its key, which lets polling carry on through an
// internet outage.
let fwGroup = null;

function groupFromJson(group) {
  const fwGroup = FWGroup.fromJson(group, FIREWALLA_IP);

  // Boxes with the "rekey" feature rotate the group key and only accept
  // messages encrypted with the rotated key, which node-firewalla ignores.
  const rkey = group.symmetricKeys[0].rkey;
  if (rkey) {
    fwGroup.symmetricKeyPlain = SecureUtil.rsaDecrypt(JSON.parse(rkey).key);
  }

  // Decrypt now, so a group that doesn't match the key pair fails here.
  fwGroup.getSymmetricKey();
  return fwGroup;
}

async function loadSavedGroup() {
  let saved;
  try {
    saved = await readFile(GROUP_PATH, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") {
      logger.warn("Could not read saved Firewalla login", error);
    }
    return null;
  }

  try {
    return groupFromJson(JSON.parse(saved));
  } catch (error) {
    logger.warn("Saved Firewalla login is unusable", error);
    return null;
  }
}

async function login() {
  const loginResponse = await firewallaCall("login", () => FWGroupApi.login());
  const groups = loginResponse?.groups;
  if (!groups?.length) {
    throw new Error(
      `Firewalla login returned no groups: ${JSON.stringify({ ...loginResponse, access_token: undefined })}`,
    );
  }
  const group = groupFromJson(groups[0]);
  logger.info("Logged in to Firewalla");

  try {
    await writeFile(GROUP_PATH, JSON.stringify(groups[0]), { mode: 0o600 });
  } catch (error) {
    logger.warn("Could not save Firewalla login", error);
  }
  return group;
}

async function getGroup() {
  if (!fwGroup) {
    fwGroup = await loadSavedGroup();
    if (fwGroup) {
      logger.info("Using saved Firewalla login");
    } else {
      fwGroup = await login();
    }
  }
  return fwGroup;
}

async function forgetGroup() {
  fwGroup = null;
  try {
    await unlink(GROUP_PATH);
  } catch (error) {
    if (error.code !== "ENOENT") {
      logger.warn("Could not remove saved Firewalla login", error);
    }
  }
}

// Descriptions of the optional requests now failing, so each failure is logged
// once rather than every poll.
const failingRequests = new Set();

// Send a request whose result only adds to the device sensors, returning null
// if it fails so the devices still update without it.
async function optionalBoxRequest(fwGroup, description, message) {
  try {
    const result = await firewallaCall(description, () =>
      FWGroupApi.sendMessageToBox(fwGroup, message),
    );
    failingRequests.delete(description);
    return result;
  } catch (error) {
    if (!failingRequests.has(description)) {
      failingRequests.add(description);
      logger.warn(error);
    }
    return null;
  }
}

function namesById(tags) {
  return Object.fromEntries(
    Object.entries(tags || {}).map(([id, tag]) => [id, tag?.name]),
  );
}

// Fetch the AP controller's network tree through the box: the box, its
// Firewalla switches and APs, and the devices connected through each. Empty
// without Firewalla APs or switches, when sensors guess the AP from the BSSID.
async function getNetworkTree(fwGroup) {
  const status = await optionalBoxRequest(
    fwGroup,
    "network tree request",
    new FWCmdMessage("fwapc", {
      method: "GET",
      path: "/status/wired_station",
    }),
  );
  return Array.isArray(status?.info?.tree) ? status.info.tree : [];
}

// Every Ethernet port on the box and on each Firewalla switch and AP, with its
// link state, for the network page. Keyed by MAC; the box's under "box", since
// its MAC is only known from the tree. Empty for what the box doesn't report.
async function getPortsByMac(fwGroup) {
  const [switches, aps, interfaces] = await Promise.all([
    optionalBoxRequest(
      fwGroup,
      "switch status request",
      new FWCmdMessage("fwapc", { method: "GET", path: "/status/switch" }),
    ),
    optionalBoxRequest(
      fwGroup,
      "AP status request",
      new FWCmdMessage("fwapc", { method: "GET", path: "/status/ap" }),
    ),
    optionalBoxRequest(
      fwGroup,
      "network state request",
      new FWGetMessage("networkState"),
    ),
  ]);

  const portsByMac = {};
  for (const [mac, status] of Object.entries(switches?.info || {})) {
    if (!Array.isArray(status?.ports)) continue;
    portsByMac[normalizeMac(mac)] = status.ports
      .map((port) => ({
        port: String(port.port),
        up: port.linkUp === true,
        speed: Number(port.linkSpeed) || null,
      }))
      .sort((a, b) => Number(a.port) - Number(b.port));
  }
  for (const [mac, status] of Object.entries(aps?.info || {})) {
    const eths = Object.entries(status?.eths || {});
    if (!eths.length) continue;
    portsByMac[normalizeMac(mac)] = eths
      .map(([name, eth]) => ({
        port: name,
        up: eth?.connected === true,
        speed: Number(eth?.linkSpeed) || null,
      }))
      .sort((a, b) =>
        a.port.localeCompare(b.port, undefined, { numeric: true }),
      );
  }

  // The box's Ethernet ports are its ethN interfaces; the WAN is marked. Their
  // link state comes as text ("1", "2500").
  portsByMac.box = Object.entries(interfaces || {})
    .filter(([name]) => /^eth\d+$/.test(name))
    .map(([name, intf]) => ({
      port: name,
      up: Number(intf?.state?.carrier) === 1,
      speed: Number(intf?.state?.speed) > 0 ? Number(intf.state.speed) : null,
      wan: intf?.config?.meta?.type === "wan",
    }))
    .sort((a, b) => a.port.localeCompare(b.port, undefined, { numeric: true }));
  return portsByMac;
}

// The device groups made in the Firewalla app, by ID, fetched each poll so a
// renamed or new group shows up.
async function getGroups(fwGroup) {
  const result = await optionalBoxRequest(
    fwGroup,
    "groups request",
    new FWGetMessage("tags"),
  );
  return result?.tags || {};
}

// The rules in force on the box, for the network page, or null if it didn't
// return them. Paused rules are not among them.
async function getPolicies(fwGroup) {
  const result = await optionalBoxRequest(
    fwGroup,
    "rules request",
    new FWGetMessage("policies"),
  );
  return Array.isArray(result?.policies) ? result.policies : null;
}

const isoTime = (seconds) =>
  Number(seconds) ? new Date(Number(seconds) * 1000).toISOString() : null;

// Isolation blocks local traffic: external to and from devices outside the
// group (or other than the device), internal between the group's own devices.
function getIsolation(policy) {
  const { external = false, internal = false } = policy?.isolation || {};
  return external || internal ? { external, internal } : null;
}

// Firewalla's rules as the network page shows them. A rule applies to the
// devices in scope, the groups in its tags ("tag:14"), or, with neither, to
// every device. Any other scope, a network ("intf:<id>"), a user or a VPN
// client, is passed on as it is.
function buildRules(policies, groupNameById) {
  return policies.map((policy) => {
    const tags = policy.tag || [];
    const groupIds = tags
      .filter((tag) => tag.startsWith("tag:"))
      .map((tag) => tag.slice(4));
    const flow = policy.lastHitFlow;
    // A "mac" rule is the older form of an "internet" one. Its target is a
    // placeholder, or the MAC of the device it applies to.
    const internet = policy.type === "mac" || policy.type === "internet";
    const ownMac =
      internet && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(policy.target)
        ? [policy.target]
        : [];
    return {
      id: String(policy.pid),
      action: policy.action || "block",
      type: internet ? "internet" : policy.type,
      target:
        policy.type === "tag"
          ? tagNames([policy.target], groupNameById)[0]
          : policy.type === "device"
            ? normalizeMac(policy.target)
            : internet
              ? null
              : policy.target,
      app: policy.app_name || null,
      category: policy.category || null,
      protocol: policy.protocol || null,
      direction: policy.direction || "bidirection",
      // On an internet block, DNS lookups are blocked too; on a domain or
      // target list, only DNS lookups are.
      dns: policy.dnsmasq_only === true,
      resolver: policy.resolver || null,
      devices: [...(policy.scope || []), ...ownMac].map(normalizeMac),
      groups: tagNames(groupIds, groupNameById),
      otherScopes: [
        ...tags.filter((tag) => !tag.startsWith("tag:")),
        ...(policy.guids || []),
      ],
      created: isoTime(policy.timestamp),
      hits: Number(policy.hitCount) || 0,
      lastHit: isoTime(policy.lastHitTs),
      lastHitDevice: normalizeMac(flow?.device),
      lastHitTo: flow
        ? [flow.host || flow.domain || flow.ip, flow.port]
            .filter(Boolean)
            .join(" port ")
        : null,
    };
  });
}

// Firewalla's device types are a fixed list that only the init message names,
// and that is a large response, so it is fetched once.
let cachedDeviceTypeById = null;

async function getDeviceTypeById(fwGroup) {
  if (!cachedDeviceTypeById) {
    const init = await optionalBoxRequest(
      fwGroup,
      "device types request",
      new FWInitMessage(),
    );
    if (init?.deviceTags) {
      cachedDeviceTypeById = namesById(init.deviceTags);
    }
  }
  return cachedDeviceTypeById || {};
}

// The network page's data: a flat list of the devices Firewalla knows, each
// naming its uplink (the box, switch or AP it connects through, how, and on
// which port or Wi-Fi network). Devices the tree doesn't place have none.
function buildTopology(
  hosts,
  tree,
  groupNameById,
  deviceTypeById,
  portsByMac = {},
  { groups = {}, policies = null } = {},
) {
  const hostByMac = new Map(hosts.map((h) => [normalizeMac(h.mac), h]));

  // The name the Firewalla app shows for each type ID ("appliance&car" is
  // "Appliance & Automobile"), from the hosts that carry one. An ID none of
  // them names is spelled out from the ID itself.
  const typeLabels = {};
  for (const h of hosts) {
    const category = h.detect?.cloud?._deviceCategory;
    if (category?.deviceTypeId && category.deviceTypeName) {
      typeLabels[category.deviceTypeId] = category.deviceTypeName;
    }
  }
  const typeLabel = (id) =>
    id &&
    (typeLabels[id] ||
      { tv: "TV" }[id] ||
      id
        .replace(/_default$/, "")
        .split("&")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" & "));

  const fromHost = (mac) => {
    const h = hostByMac.get(mac) || {};
    const type =
      tagNames(h.policy?.deviceTags ?? h.deviceTags, deviceTypeById)[0] || null;
    return {
      name: getHostName(h),
      ip: getHostIp(h),
      dhcp: getHostDhcp(h),
      vendor: h.macVendor || null,
      type,
      typeName: typeLabel(type),
      groups: tagNames(h.policy?.tags ?? h.tags, groupNameById),
      isolation: getIsolation(h.policy),
      lastActive: h.lastActive
        ? new Date(h.lastActive * 1000).toISOString()
        : null,
      firstFound: h.firstFound
        ? new Date(h.firstFound * 1000).toISOString()
        : null,
    };
  };

  // A Firewalla AP or switch shows its own extra interfaces as unnamed devices
  // in the tree. Firewalla has no host record for them, and each one's MAC
  // differs from its AP's or switch's only in the last byte.
  const gearPrefixes = new Set();
  const collectGear = (node) => {
    if (node.type !== "device") {
      gearPrefixes.add(normalizeMac(node.mac)?.slice(0, 14));
    }
    (node.children || []).forEach(collectGear);
  };
  tree.forEach(collectGear);

  const devices = new Map();
  const visit = (node, parent) => {
    const mac = normalizeMac(node.mac);
    if (!mac) return;
    if (
      node.type === "device" &&
      !node.name &&
      !hostByMac.has(mac) &&
      gearPrefixes.has(mac.slice(0, 14))
    ) {
      return;
    }
    const host = fromHost(mac);
    const wired = node.connectionType === "wired";
    const ports =
      node.type === "box"
        ? portsByMac.box
        : node.type === "device"
          ? null
          : portsByMac[mac];
    devices.set(mac, {
      mac,
      kind: node.type, // box, switch, ap or device
      ...host,
      name: node.name || host.name || (node.type === "box" ? "Firewalla" : mac),
      ip: node.ip || host.ip,
      uplink: parent
        ? {
            mac: normalizeMac(parent.mac),
            medium: wired ? "wired" : "wifi",
            port: node.parent_port ? String(node.parent_port) : null,
            ssid: wired ? null : node.ssid || null,
            band: wired ? null : node.band || null,
            rssi: wired ? null : (node.rssi ?? null),
          }
        : null,
      // The Ethernet ports of a box, switch or AP, and the one it connects to
      // its uplink by.
      ...(ports?.length
        ? { ports, ownPort: node.child_port ? String(node.child_port) : null }
        : {}),
    });
    for (const child of node.children || []) visit(child, node);
  };
  tree.forEach((node) => visit(node, null));

  // Hosts the tree doesn't place: offline, or connected through gear Firewalla
  // doesn't manage. Firewalla's own gear is left out, and so are devices with
  // no IP when the add-on hides those.
  for (const h of hosts) {
    const mac = normalizeMac(h.mac);
    if (!mac || devices.has(mac) || h.macVendor === "FIREWALLA INC") continue;
    const host = fromHost(mac);
    if (!host.ip && HIDE_DEVICES_WITHOUT_IP) continue;
    devices.set(mac, {
      mac,
      kind: "device",
      ...host,
      name: host.name || host.ip || mac,
      uplink: null,
    });
  }

  return {
    generated: new Date().toISOString(),
    interval: FIREWALLA_INTERVAL / 1000,
    devices: [...devices.values()],
    rules: policies && buildRules(policies, groupNameById),
    groupIsolation: Object.fromEntries(
      Object.entries(groups)
        .map(([id, group]) => [group?.name || id, getIsolation(group?.policy)])
        .filter(([, isolation]) => isolation),
    ),
  };
}

let topology = null;

const VIEW_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/icons.js": ["icons.js", "text/javascript; charset=utf-8"],
};

function startViewServer() {
  const port = INGRESS_PORT || VIEW_PORT;
  if (!port) {
    return;
  }

  const server = createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
      });
      res.end(body);
    };
    const from = (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    if (INGRESS_PORT && from !== SUPERVISOR_ADDRESS) {
      return send(403, "text/plain", "Forbidden");
    }
    if (req.method !== "GET") {
      return send(405, "text/plain", "Method not allowed");
    }

    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/topology.json") {
      return topology
        ? send(200, "application/json", JSON.stringify(topology))
        : send(503, "application/json", JSON.stringify({ waiting: true }));
    }
    const file = VIEW_FILES[path];
    if (!file) {
      return send(404, "text/plain", "Not found");
    }
    try {
      send(
        200,
        file[1],
        await readFile(new URL(`./www/${file[0]}`, import.meta.url)),
      );
    } catch (error) {
      logger.error("Could not serve the network page", error);
      send(500, "text/plain", "Error");
    }
  });

  server.on("error", (error) => {
    logger.error(`Network page server failed on port ${port}`, error);
  });
  if (INGRESS_PORT) {
    server.listen(port, () =>
      logger.info(`Network page on ingress port ${port}`),
    );
  } else {
    server.listen(port, "127.0.0.1", () =>
      logger.info(`Network page on http://localhost:${port}`),
    );
  }
}

async function pollFirewalla(fwGroup) {
  let networkService = new NetworkService(fwGroup);
  let speedTest = await firewallaCall("speedtest request", () =>
    networkService.getSpeedtestResults(),
  );

  try {
    // Firewalla can return no results, such as around a scheduled speedtest;
    // the sensors then keep their last value until it has one.
    const latest = speedTest?.results?.[0];
    let speedTestTimestamp =
      latest &&
      dayjs(Math.floor(latest.timestamp) * 1000).format("YYYY-MM-DDTHH:mm:ss");
    if (latest && speedTestTimestampLast !== speedTestTimestamp) {
      speedTestTimestampLast = speedTestTimestamp;
      let speedTestUpload = parseFloat(latest.result.upload.toFixed(2));
      let speedTestDownload = parseFloat(latest.result.download.toFixed(2));

      logger.info(
        `speedTest ${speedTestUpload} Mbit/s up, ${speedTestDownload} Mbit/s down (timestamp ${speedTestTimestamp})`,
      );

      const updated = await updateSensors([
        {
          id: "speedtest_upload",
          state: speedTestUpload,
          attributes: {
            icon: "mdi:speedometer",
            device_class: "data_rate",
            state_class: "measurement",
            friendly_name: "SpeedTest Upload",
            unit_of_measurement: "Mbit/s",
            timestamp: speedTestTimestamp,
          },
        },
        {
          id: "speedtest_download",
          state: speedTestDownload,
          attributes: {
            icon: "mdi:speedometer",
            device_class: "data_rate",
            state_class: "measurement",
            friendly_name: "SpeedTest Download",
            unit_of_measurement: "Mbit/s",
            timestamp: speedTestTimestamp,
          },
        },
      ]);

      // Send the same result again next poll rather than leaving the sensors
      // stale until the next speedtest.
      if (!updated) {
        speedTestTimestampLast = undefined;
      }
    }
  } catch (error) {
    logger.error(error);
  }

  // List all hosts connected to your firewalla
  let hostService = new HostService(fwGroup);
  let hosts = await firewallaCall("hosts request", () => hostService.getAll());

  const [tree, groups, deviceTypeById, portsByMac, policies] =
    await Promise.all([
      getNetworkTree(fwGroup),
      getGroups(fwGroup),
      getDeviceTypeById(fwGroup),
      getPortsByMac(fwGroup),
      getPolicies(fwGroup),
    ]);
  const groupNameById = namesById(groups);
  let devices = processHosts(hosts, {
    uplinkByMac: buildUplinkByMac(tree),
    groupNameById,
    deviceTypeById,
  });
  topology = buildTopology(
    hosts.hosts || [],
    tree,
    groupNameById,
    deviceTypeById,
    portsByMac,
    { groups, policies },
  );

  if (DEBUG_LOCAL) {
    // With the network page running locally, keep polling for it instead of
    // printing the sensors once.
    if (!VIEW_PORT) {
      console.log(JSON.stringify(devices, 0, 2));
      process.exit();
    }
  } else {
    const keepEntityIds = devices.map((d) => d.id).filter((id) => !!id);
    await cleanupFirewallaDevices(keepEntityIds);

    let foundDevice = false;
    devices.forEach((device) => {
      if (!(device.id in knownDevices)) {
        foundDevice = true;
        knownDevices[device.id] = device.attributes.friendly_name;
        logger.info(
          "Found device",
          device.attributes.friendly_name || "Unknown",
        );
      }
    });
    if (foundDevice) {
      logger.info(`${devices.length} devices`);
    }
    await updateSensors(devices);
  }
}

async function queryFirewalla() {
  try {
    await pollFirewalla(await getGroup());
  } catch (error) {
    if (!isKeyRejection(error?.cause)) {
      logger.error(error);
      return;
    }

    logger.warn("Firewalla box rejected the key, logging in again");
    await forgetGroup();
    try {
      await pollFirewalla(await getGroup());
    } catch (retryError) {
      if (isKeyRejection(retryError?.cause)) {
        await forgetGroup();
      }
      logger.error(retryError);
    }
  }
}

startViewServer();
await queryFirewalla();
setInterval(async function () {
  await queryFirewalla();
}, FIREWALLA_INTERVAL);
