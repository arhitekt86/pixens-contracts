import { ethers } from 'hardhat';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main() {
  const file = path.join(__dirname, '..', 'deployments', 'bscTestnet.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const presaleAddr = data.contracts.PixensPresale;
  const presale = await ethers.getContractAt('PixensPresale', presaleAddr);
  const stageId = await presale.currentStageId();
  const stageCount = await presale.stageCount();
  console.log('Current stageId:', stageId, 'of', stageCount);
  const block = await ethers.provider.getBlock('latest');
  console.log('Block ts:', block!.timestamp, '-', new Date(block!.timestamp * 1000).toISOString());

  // Find the stage that should be active right now
  let target = -1;
  for (let i = 0; i < Number(stageCount); i++) {
    const s = await presale.getStage(i);
    if (block!.timestamp >= Number(s.startsAt) && block!.timestamp < Number(s.endsAt)) {
      target = i;
      break;
    }
  }
  console.log('Target stage (time-active):', target);
  while (Number(stageId) < target && Number(stageId) < Number(stageCount)) {
    console.log('Advancing from', stageId, '...');
    const tx = await presale.advanceStage();
    await tx.wait();
    const newId = await presale.currentStageId();
    console.log('Now at:', newId);
    if (Number(newId) === Number(stageId)) break;
  }
  const finalId = await presale.currentStageId();
  console.log('Final stageId:', finalId);
}
main().catch((e) => { console.error(e); process.exit(1); });
