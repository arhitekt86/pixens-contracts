// PIXENS — set the Pet mint price to 0.02 BNB on BSC MAINNET.
// Owner-only (setMintPrice). Tiny tx (~0.00013 BNB gas) — 0.001 BNB is plenty.
//   npx hardhat run scripts/set-pet-price-mainnet.ts --network bscMainnet
import { ethers } from 'hardhat';

const PETS_MAINNET = '0x67975bAB98378C543EF88912ea39040609e10E03';
const NEW_PRICE = '0.03';

async function main() {
  const [signer] = await ethers.getSigners();
  console.log('Owner       :', signer.address);
  console.log('Balance     :', ethers.formatEther(await ethers.provider.getBalance(signer.address)), 'BNB');
  const pets = await ethers.getContractAt('PixensPets', PETS_MAINNET);
  console.log('Current price:', ethers.formatEther(await pets.mintPrice()), 'BNB');
  console.log(`Setting price → ${NEW_PRICE} BNB ...`);
  const tx = await pets.setMintPrice(ethers.parseEther(NEW_PRICE));
  console.log('tx hash     :', tx.hash);
  await tx.wait();
  console.log('✓ New price :', ethers.formatEther(await pets.mintPrice()), 'BNB');
}
main().catch((e) => { console.error(e); process.exit(1); });
