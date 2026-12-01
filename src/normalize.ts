// Normalization of the machine specific values in the recorded data.
//
// The data is recorded from a VM, but the values (CPU, MAC and IP addresses, disk serial numbers)
// differ for every VM and run, and the data is published on a public page. The values are replaced
// by constants so that recording the same Agama again gives the same output and nothing identifies
// the recording machine.
//
// The mapping is consistent: the same original value is always replaced by the same new value in
// all files and the replacement depends only on the structure of the data (the order of appearance
// in the canonical data), never on the original values themselves.

import net from "node:net";
import { canonicalize } from "./canonical.js";

// number of replacements by rule name
export type Report = Record<string, number>;

// a recorded response by its API path; the optional group is the dump file
export interface DumpFile {
  name: string;
  data: any;
  group?: string;
}

export const FAKE_CPU = "Demo CPU @ 3.00GHz";
export const FAKE_MODEL = "Demo Computer";
export const FAKE_REGISTRATION_CODE = "REGISTRATION-CODE";
// The disks are named DISK1, DISK2, ... in the order of appearance. The name replaces the vendor,
// the model and the serial number of the disk everywhere. See the "disks" section of Normalizer.
export const diskName = (n: number) => `DISK${n}`;

const ZERO_MAC = "00:00:00:00:00:00";
const FIRST_FAKE_MAC = 0x525400123456n;

// keys which contain IP addresses, anywhere in the data
const GATEWAY_KEYS = new Set(["gateway4", "gateway6", "nextHop"]);
const ADDRESS_LIST_KEYS = new Set(["addresses", "nameservers"]);
const NETWORK_KEY = "destination";

// The libstorage object identifiers (SIDs) change with every probing. The properties which contain
// them (see the StorageDevice* and StorageSystemInfo schemas in the OpenAPI specification): the
// "sid" of a device or a filesystem, and the references to them. Only integers are replaced
// ("devices" is usually a list of device objects).
const STORAGE_SID_KEYS = new Set([
  "sid",
  "device",
  "devices",
  "physicalVolumes",
  "availableDrives",
  "availableMdRaids",
  "availableVolumeGroups",
  "candidateDrives",
  "candidateMdRaids",
]);
// the responses with the storage data, in the "storage" property
const STORAGE_PATHS = new Set(["/api/system", "/api/proposal"]);

interface ParsedIP {
  version: 4 | 6;
  value: bigint;
  // the prefix length, only if it was present in the text
  prefix?: number;
}

function parseIPv6(text: string): bigint | undefined {
  const halves = text.split("::");
  if (halves.length > 2) return undefined;

  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;

  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return undefined;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function parseIP(text: string): ParsedIP | undefined {
  const [address, prefixText, ...rest] = text.split("/");
  if (rest.length > 0) return undefined;

  const version = net.isIP(address);
  if (version === 0) return undefined;

  let value: bigint | undefined;
  if (version === 4) {
    value = address.split(".").reduce((acc, octet) => (acc << 8n) | BigInt(octet), 0n);
  } else {
    value = parseIPv6(address);
  }
  if (value === undefined) return undefined;

  const result: ParsedIP = { version: version as 4 | 6, value };
  if (prefixText !== undefined) {
    const prefix = Number(prefixText);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > (version === 4 ? 32 : 128)) {
      return undefined;
    }
    result.prefix = prefix;
  }
  return result;
}

const bits = (ip: ParsedIP) => (ip.version === 4 ? 32 : 128);
const hex = (n: number) => n.toString(16);

// the network address of the IP, the host bits are cleared
function networkOf(ip: ParsedIP, prefix: number): bigint {
  const hostBits = BigInt(bits(ip) - prefix);
  return (ip.value >> hostBits) << hostBits;
}

function isLoopback(ip: ParsedIP): boolean {
  return ip.version === 4 ? ip.value >> 24n === 127n : ip.value === 1n;
}

function isUnspecified(ip: ParsedIP): boolean {
  return ip.value === 0n;
}

// fe80::/10
function isLinkLocal6(ip: ParsedIP): boolean {
  return ip.version === 6 && ip.value >> 118n === 0x3fan;
}

// the values which are never replaced: loopback, unspecified address and the default route
function isKept(ip: ParsedIP): boolean {
  return isLoopback(ip) || isUnspecified(ip);
}

interface Network {
  version: 4 | 6;
  address: bigint;
  prefix: number;
  index: number;
}

export class Normalizer {
  readonly report: Report = {};

  private macs = new Map<string, string>();
  // disk identity: union-find over the names and udev ids, see the "disks" section
  private diskParent = new Map<string, string>();
  // the disk number by the root of the union-find group
  private diskNumbers = new Map<string, number>();
  private nextDisk = 1;

  // the networks found in the data, in the order of appearance
  private networks = new Map<string, Network>();
  private networkCount = { 4: 0, 6: 0 };
  // original IP address (without prefix) => replacement
  private ips = new Map<string, string>();
  // original gateway addresses (collected in the first pass)
  private gateways = new Set<string>();
  // counters used for allocating the replacement addresses
  private hostCounters = new Map<string, number>();

  private count(rule: string) {
    this.report[rule] = (this.report[rule] || 0) + 1;
  }

  // Normalize the dump files. The order of the files must be stable (it affects the numbering), the
  // data is canonicalized first and the result is the new data (the input is not modified).
  // The optional "group" identifies the dump file, the files with the same group are one consistent
  // snapshot of the system (the storage identifiers are numbered separately for each group).
  normalizeAll(files: DumpFile[]): DumpFile[] {
    const canonical = files.map((f) => ({ ...f, data: canonicalize(f.data) }));

    // identify and number the disks, it needs the original udev ids, so it must run before
    // replacing them
    this.identifyDisks(canonical);
    for (const file of canonical) this.drives(file.name, file.data);

    // the first pass collects the networks and gateways, they are needed for the replacements
    for (const file of canonical) this.scan(file.data);
    for (const file of canonical) {
      file.data = this.rewrite(file.data);
      this.hardware(file.name, file.data);
    }

    this.storageIds(canonical);
    return canonical;
  }

  // ---- disks
  //
  // The vendor, model and serial number of a disk are replaced by its name DISK<n>, in the udev ids
  // (ata-DISK1, ata-DISK1-part1), in drive.model, drive.vendor and in the description of the drive.
  //
  // The numbering is by the physical disk, not by the text of the id. One disk usually has several
  // ids ("ata-...", "scsi-0ATA_...", "scsi-SATA_...", "wwn-...") and with multipath the same disk
  // is seen several times: the path devices (/dev/sda, /dev/sdb) have the same ids and the
  // multipath device (/dev/mapper/mpatha) is linked to them by the names in "multipath.wireNames".
  // So the names and ids which belong together (listed on one device, shared by devices, or linked
  // by the multipath wires) are joined into one group (union-find) and all of them get the same
  // number. Different disks never share an id, so they stay separate.

  private diskRoot(node: string): string {
    let root = node;
    while (this.diskParent.has(root) && this.diskParent.get(root) !== root) {
      root = this.diskParent.get(root)!;
    }
    if (!this.diskParent.has(root)) this.diskParent.set(root, root);
    return root;
  }

  private diskUnion(a: string, b: string) {
    const rootA = this.diskRoot(a);
    const rootB = this.diskRoot(b);
    // the smaller string is the root, so the result does not depend on the order of the unions
    if (rootA !== rootB)
      this.diskParent.set(rootA < rootB ? rootB : rootA, rootA < rootB ? rootA : rootB);
  }

  // the identity of an udev id: without the partition number, so a partition has the identity of its
  // disk ("ata-X_1-part1" => "ata-X_1", "dm-uuid-part1-mpath-W" => "dm-uuid-mpath-W")
  private udevCore(id: string): string {
    return id.replace(/^dm-uuid-part\d+-/, "dm-uuid-").replace(/-part\d+$/, "");
  }

  // the partition suffix of an udev id, "-part1" or an empty string
  private udevPartition(id: string): string {
    const number = /^dm-uuid-part(\d+)-/.exec(id)?.[1] ?? /-part(\d+)$/.exec(id)?.[1];
    return number ? `-part${number}` : "";
  }

  // the identity nodes of a disk device: its name, the udev ids and the names of the multipath wires
  private diskNodes(device: any): string[] {
    const nodes: string[] = [];
    if (typeof device.name === "string") nodes.push(`name:${device.name}`);
    for (const id of device.block?.udevIds || []) {
      if (typeof id === "string") nodes.push(`id:${this.udevCore(id)}`);
    }
    for (const wire of device.multipath?.wireNames || []) {
      if (typeof wire === "string") nodes.push(`name:${wire}`);
    }
    return nodes;
  }

  // the number of the group of the node, a new group gets the next number
  private diskNumber(node: string): number {
    const root = this.diskRoot(node);
    let n = this.diskNumbers.get(root);
    if (n === undefined) {
      n = this.nextDisk++;
      this.diskNumbers.set(root, n);
    }
    return n;
  }

  // call the callback for each disk (a device with a "drive" or a "multipath") in the storage data
  private forEachDisk(files: Array<{ name: string; data: any }>, callback: (device: any) => void) {
    const visit = (value: any) => {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value !== null && typeof value === "object") {
        if (this.isObject(value.drive) || this.isObject(value.multipath)) callback(value);
        Object.values(value).forEach(visit);
      }
    };

    for (const file of files) {
      if (STORAGE_PATHS.has(file.name) && file.data?.storage) visit(file.data.storage);
    }
  }

  private isObject(value: any): boolean {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  // join the names and ids of each disk into groups, then number the groups by their first appearance
  private identifyDisks(files: Array<{ name: string; data: any }>) {
    this.forEachDisk(files, (device) => {
      const [first, ...rest] = this.diskNodes(device);
      if (first) rest.forEach((node) => this.diskUnion(first, node));
    });

    this.forEachDisk(files, (device) => {
      const [first] = this.diskNodes(device);
      if (first) this.diskNumber(first);
    });
  }

  // replace the vendor and the model of the drives and the description of the drive device
  private drives(name: string, data: any) {
    this.forEachDisk([{ name, data }], (device) => {
      const [first] = this.diskNodes(device);
      if (!first || !this.isObject(device.drive)) return;

      const fake = diskName(this.diskNumber(first));
      for (const key of ["model", "vendor"]) {
        if (typeof device.drive[key] === "string" && device.drive[key] !== fake) {
          device.drive[key] = fake;
          this.count(`drive.${key}`);
        }
      }
      if (typeof device.description === "string" && device.description !== fake) {
        device.description = fake;
        this.count("drive.description");
      }
    });
  }

  // ---- storage identifiers

  // Renumber the storage SIDs by the order of their definition (the "sid" properties), 1, 2, ...
  // The numbering starts again for each group (dump file) because every file has its own probing.
  private storageIds(files: Array<{ name: string; data: any; group?: string }>) {
    const groups = new Map<string | undefined, typeof files>();
    for (const file of files) {
      if (!STORAGE_PATHS.has(file.name) || !file.data?.storage) continue;
      groups.set(file.group, [...(groups.get(file.group) || []), file]);
    }

    for (const group of groups.values()) {
      const sids = new Map<number, number>();
      const map = (sid: number) => {
        if (!sids.has(sid)) sids.set(sid, sids.size + 1);
        return sids.get(sid)!;
      };

      // the definitions first, to number the devices in their order: a device is numbered before
      // its partitions and filesystems, regardless of the order of the (sorted) properties
      const define = (value: any) => {
        if (Array.isArray(value)) value.forEach(define);
        else if (value !== null && typeof value === "object") {
          if (Number.isInteger(value.sid)) map(value.sid);
          Object.values(value).forEach(define);
        }
      };

      const replace = (value: any, key?: string): any => {
        if (Array.isArray(value)) return value.map((v) => replace(v, key));
        if (value !== null && typeof value === "object") {
          for (const k of Object.keys(value)) value[k] = replace(value[k], k);
          return value;
        }
        if (key && STORAGE_SID_KEYS.has(key) && Number.isInteger(value)) {
          const result = map(value);
          if (result !== value) this.count("storage.sid");
          return result;
        }
        return value;
      };

      for (const file of group) define(file.data.storage);
      for (const file of group) file.data.storage = replace(file.data.storage);
    }
  }

  // ---- hardware

  private hardware(name: string, data: any) {
    if (name !== "/api/system" || !data?.hardware) return;
    const hw = data.hardware;
    if (typeof hw.cpu === "string" && hw.cpu !== FAKE_CPU) {
      hw.cpu = FAKE_CPU;
      this.count("hardware.cpu");
    }
    if (typeof hw.model === "string" && hw.model !== FAKE_MODEL) {
      hw.model = FAKE_MODEL;
      this.count("hardware.model");
    }
  }

  // ---- pass 1: collect networks and gateways

  private scan(value: any, key?: string) {
    if (Array.isArray(value)) {
      value.forEach((v) => this.scan(v, key));
    } else if (value !== null && typeof value === "object") {
      for (const k of Object.keys(value)) this.scan(value[k], k);
    } else if (typeof value === "string" && key) {
      if (GATEWAY_KEYS.has(key)) {
        if (parseIP(value)) this.gateways.add(value);
      } else if (key === "addresses" || key === NETWORK_KEY) {
        const ip = parseIP(value);
        if (ip && ip.prefix !== undefined) this.registerNetwork(ip, ip.prefix);
      }
    }
  }

  private networkKey(ip: ParsedIP, prefix: number) {
    return `${ip.version}:${networkOf(ip, prefix)}/${prefix}`;
  }

  private registerNetwork(ip: ParsedIP, prefix: number): Network | undefined {
    // not replaced: the default route, host routes and the link local network
    if (prefix === 0 || prefix === bits(ip) || isKept(ip) || isLinkLocal6(ip)) return undefined;

    const key = this.networkKey(ip, prefix);
    let network = this.networks.get(key);
    if (!network) {
      network = {
        version: ip.version,
        address: networkOf(ip, prefix),
        prefix,
        index: this.networkCount[ip.version]++,
      };
      this.networks.set(key, network);
    }
    return network;
  }

  // the most specific known network which contains the address
  private findNetwork(ip: ParsedIP): Network | undefined {
    let found: Network | undefined;
    for (const network of this.networks.values()) {
      if (network.version !== ip.version) continue;
      const mask = BigInt(bits(ip) - network.prefix);
      if (ip.value >> mask === network.address >> mask) {
        if (!found || network.prefix > found.prefix) found = network;
      }
    }
    return found;
  }

  // ---- pass 2: replace the values

  private rewrite(value: any, key?: string): any {
    if (Array.isArray(value)) {
      const mapped = value.map((v) => this.rewrite(v, key));
      // the ids of one disk with a different vendor/model/serial text become the same text
      return key === "udevIds" ? [...new Set(mapped)] : mapped;
    }

    if (value !== null && typeof value === "object") {
      for (const k of Object.keys(value)) value[k] = this.rewrite(value[k], k);
      this.registrationInfo(value);
      return value;
    }

    if (typeof value !== "string" || !key) return value;

    if (key === "registrationCode") return this.registrationCode(value);
    if (key === "macAddress") return this.mac(value);
    if (key === "udevIds") return this.udevId(value);
    if (GATEWAY_KEYS.has(key) || ADDRESS_LIST_KEYS.has(key)) return this.address(value, key);
    if (key === NETWORK_KEY) return this.destination(value);
    return value;
  }

  // A registration code (a secret) is replaced by a constant. An empty code means "not set" and is
  // kept.
  private registrationCode(value: string): string {
    if (value === "" || value === FAKE_REGISTRATION_CODE) return value;
    this.count("registrationCode");
    return FAKE_REGISTRATION_CODE;
  }

  // The "code" property is too generic to be replaced everywhere, only in the objects which are
  // registration data: RegistrationInfo (the "addons" list, /api/software/registration) and the
  // "registered" AddonRegistration.
  private registrationInfo(value: any) {
    if (typeof value.code !== "string") return;
    if (Array.isArray(value.addons) || value.status === "registered") {
      value.code = this.registrationCode(value.code);
    }
  }

  private mac(value: string): string {
    if (value === ZERO_MAC) return value;
    const normalized = value.toUpperCase();
    let fake = this.macs.get(normalized);
    if (!fake) {
      const n = FIRST_FAKE_MAC + BigInt(this.macs.size);
      fake = n.toString(16).padStart(12, "0").match(/../g)!.join(":").toLowerCase();
      this.macs.set(normalized, fake);
    }
    if (fake !== value) this.count("macAddress");
    return fake;
  }

  // An udev id contains the vendor, the model and the serial number of the disk, e.g.
  // "ata-VBOX_HARDDISK_VB3935ee15-b5f3a849" (optionally with a partition suffix). Everything after
  // the bus type ("ata", "scsi", "wwn", "nvme", "dm", ...) is replaced by the name of the disk:
  // "ata-DISK1", "ata-DISK1-part1". Which disk it is, is decided by identifyDisks().
  private udevId(value: string): string {
    const dash = value.indexOf("-");
    if (dash < 0) return value;

    const disk = diskName(this.diskNumber(`id:${this.udevCore(value)}`));
    const result = value.slice(0, dash + 1) + disk + this.udevPartition(value);
    if (result !== value) this.count("udevIds");
    return result;
  }

  // the replacement network address, e.g. 192.168.122.0 or 2001:db8:122::
  private networkBase(network: Network): string {
    return network.version === 4
      ? `192.168.${122 + network.index}`
      : `2001:db8:122:${hex(network.index)}`;
  }

  // allocate a new host address in the network, "gateway" addresses are numbered from 1,
  // the other hosts from 0x100 (the decimal 100 in IPv4)
  private allocate(ip: ParsedIP, gateway: boolean): string {
    const network = this.findNetwork(ip);
    let base: string;
    let pool: string;

    if (network) {
      base = this.networkBase(network);
      pool = `${ip.version}:${network.index}`;
    } else if (isLinkLocal6(ip)) {
      base = "fe80";
      pool = "ll";
    } else {
      // an address from no known network (e.g. a public DNS server), use the documentation ranges
      base = ip.version === 4 ? "198.51.100" : "2001:db8:ffff";
      pool = `${ip.version}:foreign`;
    }

    const counterKey = `${pool}:${gateway ? "gw" : "host"}`;
    const n = this.hostCounters.get(counterKey) || 0;
    this.hostCounters.set(counterKey, n + 1);

    if (ip.version === 4) {
      return `${base}.${(gateway ? 1 : 100) + n}`;
    }
    return `${base}::${hex((gateway ? 1 : 0x100) + n)}`;
  }

  // an address, a gateway or a name server
  private address(value: string, key: string): string {
    const ip = parseIP(value);
    if (!ip || isKept(ip)) return value;

    const [original] = value.split("/");
    let fake = this.ips.get(original);
    if (!fake) {
      fake = this.allocate(ip, this.gateways.has(original));
      this.ips.set(original, fake);
    }

    const result = ip.prefix === undefined ? fake : `${fake}/${ip.prefix}`;
    if (result !== value) this.count(`ip.${key}`);
    return result;
  }

  // a route destination, a network (or an address if the prefix is missing)
  private destination(value: string): string {
    const ip = parseIP(value);
    if (!ip) return value;
    // an address or a host route
    if (ip.prefix === undefined || ip.prefix === bits(ip)) return this.address(value, NETWORK_KEY);

    const network = this.registerNetwork(ip, ip.prefix);
    // the default route or the link local network
    if (!network) return value;

    // the destination is a network address, replace it by the address of the replacement network
    // (a destination with host bits set is not a network address, keep it)
    if (ip.value !== network.address) return value;
    const result =
      network.version === 4
        ? `${this.networkBase(network)}.0/${ip.prefix}`
        : `${this.networkBase(network)}::/${ip.prefix}`;
    if (result !== value) this.count(`ip.${NETWORK_KEY}`);
    return result;
  }
}

// Convenience function: normalize the files with a new normalizer, resolves to the new data and
// the report.
export function normalize(files: DumpFile[]) {
  const normalizer = new Normalizer();
  const result = normalizer.normalizeAll(files);
  return { files: result, report: normalizer.report };
}

// Normalize the dump files: dumps are the dump files by name (e.g. "dump.json", "dump-de-DE.json"),
// each is an object with the responses by API path. The order of the dumps (as given by the caller)
// and the sorted API paths define the order of appearance, so it is stable. Resolves to the new
// dumps (with sorted keys) and the report.
export function normalizeDumps(dumps: Record<string, Record<string, any>>) {
  const names = Object.keys(dumps);
  const flat: Array<{ name: string; data: any; group: string }> = [];
  for (const name of names) {
    for (const apiPath of Object.keys(dumps[name]).sort()) {
      flat.push({ name: apiPath, data: dumps[name][apiPath], group: name });
    }
  }

  const { files, report } = normalize(flat);

  const result: Record<string, Record<string, any>> = {};
  let index = 0;
  for (const name of names) {
    result[name] = {};
    for (const apiPath of Object.keys(dumps[name]).sort()) {
      result[name][apiPath] = files[index++].data;
    }
  }

  return { dumps: result, report };
}
