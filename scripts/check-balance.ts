import { ethers } from 'hardhat';

async function main() {
  const [d] = await ethers.getSigners();
  const b = await ethers.provider.getBalance(d.address);
  console.log('Deployer:', d.address);
  console.log('Balance: ', ethers.formatEther(b), 'BNB');
}

main().catch((e) => { console.error(e); process.exit(1); });
