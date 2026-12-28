/** Fecha y hora de lo que se imprime (ticket y documentos firmados): `6 dic 2026 11:05` (sin coma), en la zona de la privada. */
export function fechaHora(d: Date, zona: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('es-MX', { timeZone: zona, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value.replace(/\./g, '')]),
  );
  return `${p.day} ${p.month} ${p.year} ${p.hour}:${p.minute}`;
}
