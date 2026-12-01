import test from "node:test";
import assert from "node:assert/strict";
import { normalize, FAKE_CPU, FAKE_MODEL, FAKE_REGISTRATION_CODE } from "../src/normalize.js";
import { canonicalJson } from "../src/canonical.js";

// data with the shape recorded from a real VM
function system(
  overrides: { mac?: string; ip?: string; gw?: string; disk?: string; model?: string } = {}
) {
  const mac = overrides.mac || "08:00:27:1C:75:41";
  const ip = overrides.ip || "192.168.1.109";
  const gw = overrides.gw || "192.168.1.1";
  const model = overrides.model || "VBOX HARDDISK";
  const disk = overrides.disk || "ata-VBOX_HARDDISK_VB3935ee15-b5f3a849";
  const net = ip.split(".").slice(0, 3).join(".");

  return {
    hardware: {
      cpu: "AMD Ryzen 9 7950X3D 16-Core Processor",
      memory: 4294967296,
      model: "innotek GmbH 1.2",
    },
    network: {
      devices: [
        {
          name: "lo",
          macAddress: "00:00:00:00:00:00",
          ipConfig: { addresses: ["127.0.0.1/8", "::1"] },
        },
        {
          name: "enp0s3",
          macAddress: mac,
          ipConfig: {
            addresses: [
              `${ip}/24`,
              "fd00::e5aa:b114:476e:c9f9/64",
              "fd00::ec84:80d:4182:708e/64",
              "fe80::8956:9886:ea5c:e45a/64",
            ],
            nameservers: [gw, "8.8.8.8"],
            gateway4: gw,
            routes4: [
              { destination: `${net}.0/24`, metric: 100 },
              { destination: "0.0.0.0/0", nextHop: gw, metric: 100 },
            ],
            routes6: [
              { destination: "fe80::/64", metric: 1024 },
              { destination: "fd00::/64", metric: 100 },
            ],
          },
        },
      ],
    },
    storage: {
      devices: [
        {
          name: "/dev/sda",
          description: model,
          drive: { bus: "IDE", model, type: "disk", vendor: model.split(" ")[0] },
          block: { udevIds: [disk] },
        },
        {
          name: "/dev/sda1",
          description: "Linux partition",
          block: { udevIds: [`${disk}-part1`, "wwn-0x5000c500a1b2c3d4"] },
        },
      ],
    },
  };
}

const run = (data: any) => normalize([{ name: "/api/system", data }]);

test("the hardware is replaced, the memory is kept", () => {
  const { files } = run(system());
  assert.equal(files[0].data.hardware.cpu, FAKE_CPU);
  assert.equal(files[0].data.hardware.model, FAKE_MODEL);
  assert.equal(files[0].data.hardware.memory, 4294967296);
});

test("registration codes are replaced where they are, an empty code is kept", () => {
  const data = {
    product: {
      id: "sles",
      registrationCode: "1234-5678",
      registrationEmail: "a@b",
    },
    addons: [
      { id: "x", registrationCode: "ABC" },
      { id: "y", registrationCode: "" },
    ],
    registration: {
      code: "SECRET",
      addons: [{ id: "x", registration: { status: "registered", code: "ADDON-SECRET" } }],
    },
    // "code" is only replaced in the registration data
    other: { code: "de_DE", status: "ok" },
    unrelated: { code: "keep", status: "notRegistered" },
  };
  const { files, report } = normalize([{ name: "/api/config", data }]);
  const result = files[0].data;

  assert.equal(result.product.registrationCode, FAKE_REGISTRATION_CODE);
  assert.equal(result.product.registrationEmail, "a@b");
  assert.equal(result.addons[0].registrationCode, FAKE_REGISTRATION_CODE);
  assert.equal(result.addons[1].registrationCode, "");
  assert.equal(result.registration.code, FAKE_REGISTRATION_CODE);
  assert.equal(result.registration.addons[0].registration.code, FAKE_REGISTRATION_CODE);
  assert.equal(result.other.code, "de_DE");
  assert.equal(result.unrelated.code, "keep");
  assert.equal(report.registrationCode, 4);
  assert.equal(FAKE_REGISTRATION_CODE, "REGISTRATION-CODE");

  // normalizing again changes nothing
  const again = normalize(files);
  assert.deepEqual(again.files[0].data, result);
  assert.equal(again.report.registrationCode, undefined);
});

test("MAC addresses are replaced, the loopback one is kept", () => {
  const devices = run(system()).files[0].data.network.devices;
  assert.equal(devices[0].macAddress, "00:00:00:00:00:00");
  assert.equal(devices[1].macAddress, "52:54:00:12:34:56");
});

test("the same MAC gets the same replacement in all files, a new one the next number", () => {
  const files = [
    { name: "/api/system", data: { macAddress: "AA:AA:AA:AA:AA:01" } },
    {
      name: "/api/proposal",
      data: { x: [{ macAddress: "aa:aa:aa:aa:aa:02" }, { macAddress: "AA:AA:AA:AA:AA:01" }] },
    },
  ];
  const result = normalize(files).files;
  assert.equal(result[0].data.macAddress, "52:54:00:12:34:56");
  assert.equal(result[1].data.x[0].macAddress, "52:54:00:12:34:57");
  assert.equal(result[1].data.x[1].macAddress, "52:54:00:12:34:56");
});

test("udev ids lose the vendor, model and serial number, the bus and the partition suffix are kept", () => {
  const devices = run(system()).files[0].data.storage.devices;
  assert.deepEqual(devices[0].block.udevIds, ["ata-DISK1"]);
  assert.deepEqual(devices[1].block.udevIds, ["ata-DISK1-part1", "wwn-DISK2"]);
});

test("IP addresses are replaced consistently", () => {
  const device = run(system()).files[0].data.network.devices[1].ipConfig;
  const [host, ula1, ula2, linkLocal] = device.addresses;

  assert.equal(host, "192.168.122.100/24");
  // the gateway is in the same (replaced) network as the host
  assert.equal(device.gateway4, "192.168.122.1");
  // the name server which is the gateway gets the same address, the public one a documentation one
  assert.deepEqual(device.nameservers, ["192.168.122.1", "198.51.100.100"]);
  assert.equal(device.routes4[0].destination, "192.168.122.0/24");
  assert.deepEqual(device.routes4[1], {
    destination: "0.0.0.0/0",
    metric: 100,
    nextHop: "192.168.122.1",
  });
  // IPv6: the privacy addresses differ for each run, they are replaced in the replaced network
  assert.equal(ula1, "2001:db8:122:0::100/64");
  assert.equal(ula2, "2001:db8:122:0::101/64");
  assert.equal(device.routes6[1].destination, "2001:db8:122:0::/64");
  assert.equal(linkLocal, "fe80::100/64");
  // the link local network and the loopback are kept
  assert.equal(device.routes6[0].destination, "fe80::/64");
  assert.deepEqual(run(system()).files[0].data.network.devices[0].ipConfig.addresses, [
    "127.0.0.1/8",
    "::1",
  ]);
});

test("two recordings from different VMs give identical output", () => {
  const one = run(system());
  const two = run(
    system({
      mac: "52:54:00:AA:BB:CC",
      ip: "10.20.30.44",
      gw: "10.20.30.254",
      disk: "ata-Samsung_SSD_860_EVO_S3Z9NB0K123456A",
      model: "Samsung SSD 860",
    })
  );
  assert.equal(canonicalJson(one.files[0].data), canonicalJson(two.files[0].data));
  assert.deepEqual(one.report, two.report);
});

test("the result does not depend on the key order of the input", () => {
  const data = system();
  const shuffled = JSON.parse(JSON.stringify(data), (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).reverse())
      : v
  );
  assert.equal(canonicalJson(run(data).files[0].data), canonicalJson(run(shuffled).files[0].data));
});

test("normalizing is idempotent", () => {
  const once = run(system()).files[0].data;
  const twice = run(once);
  assert.equal(canonicalJson(once), canonicalJson(twice.files[0].data));
  assert.deepEqual(twice.report, {});
});

test("the input data is not modified", () => {
  const data = system();
  const copy = JSON.stringify(data);
  run(data);
  assert.equal(JSON.stringify(data), copy);
});

test("the report counts the replacements", () => {
  const { report } = run(system());
  assert.equal(report["hardware.cpu"], 1);
  assert.equal(report["hardware.model"], 1);
  assert.equal(report["macAddress"], 1);
  assert.equal(report["udevIds"], 3);
  assert.ok(report["ip.addresses"] >= 4);
});

test("unrelated data is not touched", () => {
  const data = {
    products: [{ id: "Tumbleweed", name: "openSUSE Tumbleweed" }],
    note: "192.168.1.1",
  };
  assert.deepEqual(run(data).files[0].data, data);
});

import { normalizeDumps } from "../src/normalize.js";

test("normalizeDumps keeps the structure and uses the same replacements in all files", () => {
  const dumps = {
    "dump.json": { "/api/b": { macAddress: "AA:AA:AA:AA:AA:01" } },
    "dump-de-DE.json": {
      "/api/system": system(),
      "/api/a": { macAddress: "AA:AA:AA:AA:AA:01" },
    },
  };
  const { dumps: result } = normalizeDumps(dumps);

  assert.deepEqual(Object.keys(result), ["dump.json", "dump-de-DE.json"]);
  assert.deepEqual(Object.keys(result["dump-de-DE.json"]), ["/api/a", "/api/system"]);
  // the same MAC in both files, the numbering follows the file order
  assert.equal(result["dump.json"]["/api/b"].macAddress, "52:54:00:12:34:56");
  assert.equal(result["dump-de-DE.json"]["/api/a"].macAddress, "52:54:00:12:34:56");
  assert.equal(result["dump-de-DE.json"]["/api/system"].hardware.cpu, FAKE_CPU);
});

// storage data with libstorage identifiers (SIDs) as in /api/system and /api/proposal
function storage(base: number) {
  const sid = (n: number) => base + n;
  return {
    availableDrives: [sid(5)],
    candidateDrives: [sid(5)],
    devices: [
      {
        sid: sid(5),
        name: "/dev/sda",
        block: { size: 34359738368 },
        partitions: [{ sid: sid(7), filesystem: { sid: sid(9) }, name: "/dev/sda1" }],
      },
      { sid: sid(12), name: "/dev/md0", md: { devices: [sid(5)] } },
      {
        sid: sid(13),
        name: "/dev/system",
        volumeGroup: { physicalVolumes: [sid(7)], size: 1005 },
      },
    ],
    // not an identifier
    size: 4,
  };
}

test("storage identifiers are renumbered by the order of definition and keep the references", () => {
  const data = { storage: storage(1000), actions: [] as any[] };
  const proposal = {
    storage: { actions: [{ device: 1005, text: "x" }, { device: 1007 }], devices: [] },
  };
  const { files } = normalize([
    { name: "/api/system", data, group: "dump-en-US.json" },
    { name: "/api/proposal", data: proposal, group: "dump-en-US.json" },
  ]);

  const st = files[0].data.storage;
  assert.deepEqual(st.availableDrives, [1]);
  assert.deepEqual(st.candidateDrives, [1]);
  assert.deepEqual(
    st.devices.map((d: any) => d.sid),
    [1, 4, 5]
  );
  // a drive is numbered before its partitions and filesystems
  assert.equal(st.devices[0].partitions[0].sid, 2);
  assert.equal(st.devices[0].partitions[0].filesystem.sid, 3);
  assert.deepEqual(st.devices[1].md.devices, [1]);
  assert.deepEqual(st.devices[2].volumeGroup.physicalVolumes, [2]);
  // a size is not an identifier even if the value is a known SID
  assert.equal(st.devices[2].volumeGroup.size, 1005);
  assert.equal(st.devices[0].block.size, 34359738368);
  assert.equal(st.size, 4);
  // the proposal uses the numbers of the same snapshot
  assert.deepEqual(
    files[1].data.storage.actions.map((a: any) => a.device),
    [1, 2]
  );
});

test("each dump file has its own numbering and identical probes give identical data", () => {
  const dumps = {
    "dump-a.json": { "/api/system": { storage: storage(100) } },
    "dump-b.json": { "/api/system": { storage: storage(5000) } },
  };
  const { dumps: result } = normalizeDumps(dumps);
  assert.equal(
    canonicalJson(result["dump-a.json"]["/api/system"]),
    canonicalJson(result["dump-b.json"]["/api/system"])
  );
});

test("the vendor, model and description of a disk are replaced, other descriptions are kept", () => {
  const { files, report } = run(system());
  const devices = files[0].data.storage.devices;
  assert.equal(devices[0].description, "DISK1");
  assert.deepEqual(devices[0].drive, { bus: "IDE", model: "DISK1", type: "disk", vendor: "DISK1" });
  // not a drive
  assert.equal(devices[1].description, "Linux partition");
  assert.equal(report["drive.model"], 1);
  assert.equal(report["drive.vendor"], 1);
  assert.equal(report["drive.description"], 1);
});

test("the disks are numbered DISK1, DISK2, ... consistently in the udev ids and the drives", () => {
  const drive = (name: string, model: string, udevId?: string) => ({
    name,
    description: model,
    drive: { model, vendor: model.split(" ")[0] },
    block: { udevIds: udevId ? [udevId] : [] },
  });
  const files = [
    {
      name: "/api/proposal",
      data: {
        storage: { devices: [drive("/dev/sdb", "WD Red", "ata-WDC_WD40EFRX_WD-WCC4E0000001")] },
      },
    },
    {
      name: "/api/system",
      data: {
        storage: {
          devices: [
            drive("/dev/sda", "VBOX HARDDISK", "ata-VBOX_HARDDISK_VB1"),
            drive("/dev/sdb", "WD Red", "ata-WDC_WD40EFRX_WD-WCC4E0000001"),
            // no udev id
            drive("/dev/vda", "Virtio Block Device"),
          ],
        },
      },
    },
  ];

  const result = normalize(files).files;
  const names = (devices: any[]) =>
    devices.map((d) => [d.name, d.description, d.drive.model, d.drive.vendor, d.block.udevIds[0]]);

  // the order of appearance: first the proposal (the files are processed in the given order)
  assert.deepEqual(names(result[0].data.storage.devices), [
    ["/dev/sdb", "DISK1", "DISK1", "DISK1", "ata-DISK1"],
  ]);
  assert.deepEqual(names(result[1].data.storage.devices), [
    ["/dev/sda", "DISK2", "DISK2", "DISK2", "ata-DISK2"],
    ["/dev/sdb", "DISK1", "DISK1", "DISK1", "ata-DISK1"],
    ["/dev/vda", "DISK3", "DISK3", "DISK3", undefined],
  ]);
});

// A system with multipath: /dev/sda and /dev/sdb are two paths to the same disk, /dev/mapper/mpatha
// is the multipath device, /dev/sdc is another (single path) disk with several udev ids.
function multipath(wwid: string, serial: string) {
  const paths = [`scsi-3${wwid}`, `wwn-0x${wwid}`];
  const path = (name: string, extra: string[] = []) => ({
    name,
    description: "IBM 2145",
    drive: { model: "2145", type: "disk", vendor: "IBM" },
    block: { udevIds: [...paths, ...extra] },
  });

  return {
    storage: {
      devices: [
        path("/dev/sda"),
        path("/dev/sdb"),
        {
          name: "/dev/mapper/mpatha",
          description: "Multipath 2145",
          drive: { model: "2145", type: "multipath", vendor: "IBM" },
          multipath: { wireNames: ["/dev/sda", "/dev/sdb"] },
          block: { udevIds: ["dm-name-mpatha", `dm-uuid-mpath-3${wwid}`] },
          partitions: [
            {
              name: "/dev/mapper/mpatha-part1",
              description: "Linux partition",
              block: {
                udevIds: ["dm-name-mpatha-part1", `dm-uuid-part1-mpath-3${wwid}`],
              },
            },
          ],
        },
        // a SATA disk has several ids for the same disk
        {
          name: "/dev/sdc",
          description: "Samsung SSD",
          drive: { model: "Samsung SSD", type: "disk", vendor: "Samsung" },
          block: {
            udevIds: [
              `ata-Samsung_SSD_${serial}`,
              `scsi-0ATA_Samsung_SSD_${serial}`,
              `scsi-SATA_Samsung_SSD_${serial}`,
              `wwn-0x5002538${serial.toLowerCase()}`,
            ],
          },
          partitions: [
            {
              name: "/dev/sdc1",
              block: {
                udevIds: [
                  `ata-Samsung_SSD_${serial}-part1`,
                  `scsi-0ATA_Samsung_SSD_${serial}-part1`,
                ],
              },
            },
          ],
        },
      ],
    },
  };
}

test("multipath: all paths and the multipath device of the same disk get the same name", () => {
  const { files } = normalize([
    { name: "/api/system", data: multipath("600508b400105e210000900000490000", "S3Z9NB0K123456A") },
  ]);
  const [sda, sdb, mpath, sdc] = files[0].data.storage.devices;

  // the same disk seen twice
  for (const dev of [sda, sdb]) {
    assert.equal(dev.description, "DISK1");
    assert.equal(dev.drive.model, "DISK1");
    assert.equal(dev.drive.vendor, "DISK1");
    assert.deepEqual(dev.block.udevIds, ["scsi-DISK1", "wwn-DISK1"]);
  }

  // the multipath device is the same disk, the ids of the partition are the ids of the disk with the
  // partition suffix (in both forms)
  assert.equal(mpath.description, "DISK1");
  assert.equal(mpath.drive.model, "DISK1");
  assert.equal(mpath.drive.type, "multipath");
  assert.deepEqual(mpath.block.udevIds, ["dm-DISK1"]);
  assert.deepEqual(mpath.multipath.wireNames, ["/dev/sda", "/dev/sdb"]);
  assert.deepEqual(mpath.partitions[0].block.udevIds, ["dm-DISK1-part1"]);
  assert.equal(mpath.partitions[0].description, "Linux partition");

  // another disk is another number, all its ids (and its partition) belong to the same disk
  assert.equal(sdc.description, "DISK2");
  assert.equal(sdc.drive.vendor, "DISK2");
  assert.deepEqual(sdc.block.udevIds, ["ata-DISK2", "scsi-DISK2", "wwn-DISK2"]);
  assert.deepEqual(sdc.partitions[0].block.udevIds, ["ata-DISK2-part1", "scsi-DISK2-part1"]);
});

test("multipath: the device is the same disk even if it is only linked by the wire names", () => {
  // the multipath device and the paths do not share any id
  const data = {
    storage: {
      devices: [
        { name: "/dev/sda", drive: { model: "A" }, block: { udevIds: ["scsi-3aaa"] } },
        { name: "/dev/sdb", drive: { model: "A" }, block: { udevIds: ["scsi-3aaa"] } },
        {
          name: "/dev/mapper/mpatha",
          drive: { model: "A", type: "multipath" },
          multipath: { wireNames: ["/dev/sda", "/dev/sdb"] },
          block: { udevIds: ["dm-uuid-mpath-3bbb"] },
        },
        { name: "/dev/sdc", drive: { model: "B" }, block: { udevIds: ["scsi-3ccc"] } },
      ],
    },
  };
  const devices = normalize([{ name: "/api/system", data }]).files[0].data.storage.devices;
  assert.deepEqual(
    devices.map((d: any) => d.drive.model),
    ["DISK1", "DISK1", "DISK1", "DISK2"]
  );
});

test("multipath: the numbers are the same in the proposal and in all dump files", () => {
  const dumps = {
    "dump-a.json": {
      "/api/proposal": { storage: { devices: [multipath("aaa", "S1").storage.devices[3]] } },
      "/api/system": multipath("aaa", "S1"),
    },
    "dump-b.json": { "/api/system": multipath("aaa", "S1") },
  };
  const { dumps: result } = normalizeDumps(dumps);

  // the proposal comes first and has only /dev/sdc, so it is DISK1 everywhere
  const sdcA = result["dump-a.json"]["/api/proposal"].storage.devices[0];
  assert.equal(sdcA.description, "DISK1");
  const systemA = result["dump-a.json"]["/api/system"].storage.devices;
  assert.deepEqual(
    systemA.map((d: any) => d.description),
    ["DISK2", "DISK2", "DISK2", "DISK1"]
  );
  assert.equal(
    canonicalJson(systemA),
    canonicalJson(result["dump-b.json"]["/api/system"].storage.devices)
  );
});

test("multipath: two recordings (other serial numbers and WWIDs) give identical output, normalizing is idempotent", () => {
  const one = normalize([{ name: "/api/system", data: multipath("600508b4001", "S3Z9NB0K1") }]);
  const two = normalize([{ name: "/api/system", data: multipath("600a0b8000f", "XXXXXXXX2") }]);
  assert.equal(canonicalJson(one.files[0].data), canonicalJson(two.files[0].data));

  const again = normalize([{ name: "/api/system", data: one.files[0].data }]);
  assert.equal(canonicalJson(one.files[0].data), canonicalJson(again.files[0].data));
  assert.deepEqual(again.report, {});
});

test("a disk with several ids is one disk, the ids with the same bus are merged", () => {
  const data = {
    storage: {
      devices: [
        {
          name: "/dev/sda",
          drive: { model: "M" },
          block: { udevIds: ["ata-M_1", "scsi-0ATA_M_1", "scsi-SATA_M_1", "wwn-0x500"] },
        },
        { name: "/dev/sdb", drive: { model: "N" }, block: { udevIds: ["ata-N_2"] } },
      ],
    },
  };
  const devices = normalize([{ name: "/api/system", data }]).files[0].data.storage.devices;
  assert.deepEqual(devices[0].block.udevIds, ["ata-DISK1", "scsi-DISK1", "wwn-DISK1"]);
  assert.deepEqual(devices[1].block.udevIds, ["ata-DISK2"]);
  assert.equal(devices[1].drive.model, "DISK2");
});
