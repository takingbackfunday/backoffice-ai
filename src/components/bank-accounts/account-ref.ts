/** Short disambiguating reference for lookalike account names (never a lookup key). */
export function accountRef(id: string): string {
  return `#${id.slice(-6)}`
}
