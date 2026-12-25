/** The live tests drop every omni_flows table, so the database must be named for testing. */
export function assertTestDatabase(url: string): void {
  const name = new URL(url).pathname.slice(1);
  if (!/(^|_)test($|_)/.test(name)) {
    throw new Error(`Refusing to drop tables: database "${name}" has no "test" in its name`);
  }
}
