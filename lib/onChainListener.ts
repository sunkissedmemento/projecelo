import { createPublicClient, http, parseAbiItem } from "viem";
import { celoAlfajores } from "viem/chains";
 
const VAULT_ADDRESS = process.env.NEXT_PUBLIC_VAULT_ADDRESS as `0x${string}`;
 
const publicClient = createPublicClient({
  chain: celoAlfajores,
  transport: http("https://alfajores-forno.celo-testnet.org"),
});
 
export async function startOnChainListener(
  userAddress: string,
  logger: TransactionLogger
) {
  // Watch Withdrawn events for this user
  const unwatch = publicClient.watchContractEvent({
    address: VAULT_ADDRESS,
    abi: [
      parseAbiItem(
        "event Withdrawn(address indexed user, uint256 amount, string category, string label, uint256 timestamp)"
      ),
    ],
    eventName: "Withdrawn",
    args: { user: userAddress as `0x${string}` },
    onLogs: (logs) => {
      for (const log of logs) {
        const { amount, category, label, timestamp } = log.args as {
          amount: bigint;
          category: string;
          label: string;
          timestamp: bigint;
        };
        logger.logOnChain(
          Number(amount) / 1e18,
          category,
          label,
          log.transactionHash!,
          Number(log.blockNumber),
          Number(timestamp)
        );
        console.log(`[OnChain] Logged: ₱${Number(amount) / 1e18} ${category} — ${label}`);
      }
    },
  });
 
  return unwatch; // call to stop listening
}