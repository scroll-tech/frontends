import { type Address, type ContractFunctionParameters, createPublicClient, erc20Abi, fallback, http, isAddress } from "viem"
import { mainnet, scroll } from "viem/chains"

// Server only. The reserve wallet list is private and this repo is public: keep the addresses in
// SCR_RESERVE_WALLETS and out of the code, the logs and the error messages.

const ETHEREUM_SCR = "0xD26426393d9ccE416D36b3310F6D02eefF2796fB"
const SCROLL_SCR = "0xd29687c813D741E2F938F4aC377128810E217b1b"
// L1 bridge gateway: holds the Ethereum SCR that has not been released to migrated holders yet
const ETHEREUM_SCR_GATEWAY = "0x49571d73e6e7698cbef0b2283277bc18bbfad703"

const ETHEREUM_RPC_URLS = ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://1rpc.io/eth"]
const SCROLL_RPC_URLS = ["https://rpc.scroll.io"]

const UNIT = 10n ** 18n
// Fixed on purpose: migrating burns SCR on Scroll, so neither chain's totalSupply() is the real total
const TOTAL_SUPPLY = 1_000_000_000n * UNIT

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n)

type SupplyInput = {
  ethereumReserves: bigint
  // absent once Scroll's public RPC is shut down
  scroll?: { reserves: bigint; totalSupply: bigint; gatewayBalance: bigint }
}

export const calculateCirculatingSupply = ({ ethereumReserves, scroll }: SupplyInput) => {
  let nonCirculating = ethereumReserves

  if (scroll) {
    // Burned on Scroll but not claimed on Ethereum yet, so in nobody's balance. Without this the
    // figure would jump for hours each time a reserve wallet migrates.
    const inTransit = scroll.gatewayBalance - scroll.totalSupply
    if (inTransit < 0n) throw new Error("SCR supply: gateway holds less than the Scroll supply")
    nonCirculating += scroll.reserves + inTransit
  }

  if (nonCirculating > TOTAL_SUPPLY) throw new Error("SCR supply: reserves exceed the total supply")

  return ((TOTAL_SUPPLY - nonCirculating) / UNIT).toString()
}

const getReserveWallets = () => {
  const wallets = (process.env.SCR_RESERVE_WALLETS ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(wallet => wallet.toLowerCase())

  if (!wallets.length) throw new Error("SCR supply: SCR_RESERVE_WALLETS is not set")
  const invalid = wallets.findIndex(wallet => !isAddress(wallet))
  if (invalid >= 0) throw new Error(`SCR supply: entry ${invalid + 1} of SCR_RESERVE_WALLETS is not an address`)

  return Array.from(new Set(wallets)) as Address[]
}

const createClient = (chain: typeof mainnet | typeof scroll, customUrl: string | undefined, defaultUrls: string[]) =>
  createPublicClient({
    chain,
    transport: fallback((customUrl ? [customUrl] : defaultUrls).map(url => http(url, { timeout: 5_000, retryCount: 1 }))),
  })

const readBalances = async (client: ReturnType<typeof createClient>, token: Address, holders: Address[]) => {
  try {
    // one eth_call (batchSize 0), so every value comes from the same block; any failure rejects
    const contracts: ContractFunctionParameters[] = [
      { address: token, abi: erc20Abi, functionName: "totalSupply" },
      ...holders.map(holder => ({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] })),
    ]
    const [totalSupply, ...balances] = (await client.multicall({ allowFailure: false, batchSize: 0, contracts })) as bigint[]
    return { totalSupply, balances }
  } catch {
    // viem errors include the wallets and the RPC URL, so the original must not be logged
    throw new Error(`SCR supply: failed to read balances on ${client.chain?.name}`)
  }
}

export const readCirculatingSupply = async () => {
  const wallets = getReserveWallets()
  const ethereumClient = createClient(mainnet, process.env.SCR_ETHEREUM_RPC_URL, ETHEREUM_RPC_URLS)
  const readEthereum = readBalances(ethereumClient, ETHEREUM_SCR, [ETHEREUM_SCR_GATEWAY, ...wallets])

  if (process.env.SCR_ETHEREUM_ONLY === "true") {
    const { balances } = await readEthereum
    return calculateCirculatingSupply({ ethereumReserves: sum(balances.slice(1)) })
  }

  const scrollClient = createClient(scroll, process.env.SCR_SCROLL_RPC_URL, SCROLL_RPC_URLS)
  const [ethereum, legacy] = await Promise.all([readEthereum, readBalances(scrollClient, SCROLL_SCR, wallets)])
  const [gatewayBalance, ...ethereumReserves] = ethereum.balances

  return calculateCirculatingSupply({
    ethereumReserves: sum(ethereumReserves),
    scroll: { reserves: sum(legacy.balances), totalSupply: legacy.totalSupply, gatewayBalance },
  })
}
