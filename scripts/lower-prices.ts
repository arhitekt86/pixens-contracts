import { ethers } from 'hardhat';
import addrs from '../deployments/bscTestnet.json';

async function main() {
  const [signer] = await ethers.getSigners();
  console.log('Owner:', signer.address);

  const genesis = await ethers.getContractAt('PixensGenesis', (addrs as any).contracts.PixensGenesis.address);
  const pets    = await ethers.getContractAt('PixensPets',    (addrs as any).contracts.PixensPets.address);

  console.log('Lowering Genesis prices to 0.001/0.0005/0.0001 BNB...');
  await (await genesis.setPrices(
    ethers.parseEther('0.001'),
    ethers.parseEther('0.0005'),
    ethers.parseEther('0.0001'),
  )).wait();

  console.log('Lowering Pets price to 0.0001 BNB...');
  await (await pets.setMintPrice(ethers.parseEther('0.0001'))).wait();

  console.log('✓ Done');
}
main().catch((e) => { console.error(e); process.exit(1); });
