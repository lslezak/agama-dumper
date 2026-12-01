#! /usr/bin/env node

import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { program } from "commander";

// define command line arguments
program
  .description("Start an Agama instance in a VM")
  .requiredOption("-i, --iso <iso>", "ISO image to boot")
  .option("-p, --password <password>", "Root password (default: a random one)")
  .option("-f, --firmware <file>", "EFI firmware (OVMF) image (default: autodetected)");

program.parse();
const options = program.opts();

// Root password configured for the started Agama instance. The password is passed on the kernel
// command line, so it cannot contain whitespace. The random one uses base64url, it avoids "+", "/"
// and "=" which could be a problem there as well.
const password: string =
  options.password ?? crypto.randomBytes(8).toString("base64url").slice(0, 8);

if (password === "" || /\s/.test(password)) {
  console.error("The password must not be empty or contain whitespace");
  process.exit(1);
}

// the usual locations of an OVMF image containing both the code and the variable store
const FIRMWARE_CANDIDATES = [
  "/usr/share/qemu/ovmf-x86_64-4m.bin", // openSUSE (qemu-ovmf-x86_64)
  "/usr/share/qemu/ovmf-x86_64.bin",
  "/usr/share/OVMF/OVMF.fd", // Debian, Ubuntu (old)
  "/usr/share/ovmf/OVMF.fd", // Debian, Ubuntu
  "/usr/share/edk2/ovmf/OVMF.fd", // Fedora
  "/usr/share/edk2-ovmf/x64/OVMF.fd", // Arch
];

// the EFI firmware image: the one from the command line or the first existing candidate
function findFirmware(): string {
  const firmware =
    options.firmware ?? FIRMWARE_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!firmware || !fs.existsSync(firmware)) {
    throw new Error(
      "EFI firmware (OVMF) not found, install it (e.g. the qemu-ovmf-x86_64 package) " +
        "or use the --firmware option",
    );
  }
  return firmware;
}

// the local ports for the forwarded VM ports, the first free port from the preferred one is used
const PORTS = { https: 4433, http: 8088, ssh: 2222 };

// true if nothing listens on the port (on any address, the VM forwards on all of them)
const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });

// the first free port starting at "preferred", skipping the already chosen ports
async function findPort(preferred: number, taken: number[]): Promise<number> {
  for (let port = preferred; port <= 65535; port++) {
    if (!taken.includes(port) && (await isFree(port))) return port;
  }
  throw new Error(`No free port found from ${preferred}`);
}

// Ignore SIGTERM in this process (the handler runs only after QEMU exits). When the whole process
// group is stopped by a wrapper script (agama-iso-dumper), QEMU is terminated and the temporary
// files below are still cleaned up.
process.on("SIGTERM", () => {});

async function main() {
  let tmpdir;
  try {
    const firmware = findFirmware();

    tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), "agama-vm-"));

    // create 50GiB sparse file for the raw disk image
    const disk = path.join(tmpdir, "disk");
    fs.writeFileSync(disk, "");
    fs.truncateSync(disk, 50 * 1024 ** 3);

    const linux = path.join(tmpdir, "linux");
    const initrd = path.join(tmpdir, "initrd");

    // extract a file from the ISO image, use "isoinfo" if available, otherwise fall back to "xorriso"
    const extract = (source: string, target: string) => {
      const result = spawnSync("isoinfo", ["-R", "-i", options.iso, "-x", source, ">", target], {
        shell: true,
      });

      // exit code 127 = command not found in the shell
      if (result.status === 127) {
        spawnSync(
          "xorriso",
          ["-osirrox", "on", "-indev", options.iso, "-extract", source, target],
          { stdio: "inherit" },
        );
      }
    };

    extract("/boot/x86_64/loader/linux", linux);
    extract("/boot/x86_64/loader/initrd", initrd);

    // there is a race condition between the port check and the actual use,
    // but the check should be fast so the time window is very tiny,
    // in the worst case the VM would just fail at start
    const httpsPort = await findPort(PORTS.https, []);
    const httpPort = await findPort(PORTS.http, [httpsPort]);
    const sshPort = await findPort(PORTS.ssh, [httpsPort, httpPort]);

    console.log("Starting Agama VM...\n");
    console.log(`Connect to http://localhost:${httpPort} or https://localhost:${httpsPort}`);
    console.log(`Or use "ssh root@localhost -p ${sshPort}"`);
    // a password given by the user is known already, print only the generated one
    if (options.password === undefined) console.log(`Root password: ${password}`);

    spawnSync("qemu-kvm", [
      // boot in the EFI mode
      "-bios",
      firmware,
      "-cpu",
      "host",
      "-m",
      "4G",
      "-smp",
      "4",
      "-drive",
      `format=raw,file=${disk}`,
      "-nic",
      // forward HTTP (80), HTTPS (443) and SSH (22) to the free local ports
      `user,hostfwd=tcp::${httpsPort}-:443,hostfwd=tcp::${httpPort}-:80,hostfwd=tcp::${sshPort}-:22`,
      "-kernel",
      linux,
      "-initrd",
      initrd,
      "-append",
      `live.password=${password}`,
      "-cdrom",
      options.iso,
    ]);
  } finally {
    if (tmpdir) {
      fs.rmSync(tmpdir, { recursive: true });
    }
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
