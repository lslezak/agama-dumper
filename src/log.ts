// print a warning on stderr
export function warn(msg: string) {
  process.stderr.write(msg);
  process.stderr.write("\n");
}
