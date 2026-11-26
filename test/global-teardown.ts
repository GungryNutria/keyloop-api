import { execFileSync } from 'node:child_process';

export default function globalTeardown(): void {
  const nombre = (globalThis as Record<string, unknown>).__keyloopContenedor as string | undefined;
  if (nombre) execFileSync('docker', ['rm', '-f', nombre], { stdio: 'ignore' });
}
