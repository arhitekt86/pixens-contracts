// Extract just the ABI from each compiled artifact and write to
// frontend/src/contracts/abis/<Name>.json. Run after each compile so
// frontend wagmi calls always reflect latest contract sigs.

import * as fs from 'node:fs';
import * as path from 'node:path';

const NAMES = [
  'PixensGenesis',
  'PixensPets',
  'PixensEggs',
  'PixensBreeding',
  'PixensTournament',
  'PixensMarketplace',
  'PixensAuctions',
  'PixensVRF',
  'PixensPresale',
];

const artifactsDir = path.join(__dirname, '..', 'artifacts', 'contracts');
const outDir = path.join(__dirname, '..', '..', 'frontend', 'src', 'contracts', 'abis');

if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

for (const name of NAMES) {
  const inPath = path.join(artifactsDir, `${name}.sol`, `${name}.json`);
  if (!fs.existsSync(inPath)) {
    console.warn(`  ✗ Skip ${name} — artifact not found at ${inPath}`);
    continue;
  }
  const artifact = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const outPath = path.join(outDir, `${name}.json`);
  fs.writeFileSync(outPath, JSON.stringify(artifact.abi, null, 2));
  console.log(`  ✓ ${name} → ${outPath}`);
}
