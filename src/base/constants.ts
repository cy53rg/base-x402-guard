import type { Address, Hex } from "viem";

export type BaseNetworkId = "mainnet" | "sepolia";

export interface BaseUsdcConfig {
  readonly address: Address;
  readonly symbol: "USDC";
  readonly decimals: 6;
  readonly eip712Name: string;
  readonly eip712Version: string;
}

export interface BaseSmartWalletConfig {
  readonly coinbaseFactoryV1: Address;
  readonly coinbaseImplementationV1: Address;
  readonly entryPointV06: Address;
  readonly entryPointV07: Address;
}

export interface BaseNetworkConfig {
  readonly id: BaseNetworkId;
  readonly name: string;
  readonly chainId: number;
  readonly caip2: `eip155:${number}`;
  readonly rpcUrl: string;
  readonly explorerUrl: string;
  readonly nativeCurrency: {
    readonly name: "Ether";
    readonly symbol: "ETH";
    readonly decimals: 18;
  };
  readonly usdc: BaseUsdcConfig;
  readonly smartWallet: BaseSmartWalletConfig;
}

export const CANONICAL_BASE_SMART_WALLET: BaseSmartWalletConfig = {
  coinbaseFactoryV1: "0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a",
  coinbaseImplementationV1: "0x000100abaad02f1cfC8Bbe32bD5a564817339E72",
  entryPointV06: "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
  entryPointV07: "0x0000000071727De22E5E9d8BAf0edAc6f37da032"
};

export const BASE_NETWORKS: Record<BaseNetworkId, BaseNetworkConfig> = {
  mainnet: {
    id: "mainnet",
    name: "Base Mainnet",
    chainId: 8453,
    caip2: "eip155:8453",
    rpcUrl: "https://mainnet.base.org",
    explorerUrl: "https://basescan.org",
    nativeCurrency: {
      name: "Ether",
      symbol: "ETH",
      decimals: 18
    },
    usdc: {
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      decimals: 6,
      eip712Name: "USD Coin",
      eip712Version: "2"
    },
    smartWallet: CANONICAL_BASE_SMART_WALLET
  },
  sepolia: {
    id: "sepolia",
    name: "Base Sepolia",
    chainId: 84532,
    caip2: "eip155:84532",
    rpcUrl: "https://sepolia.base.org",
    explorerUrl: "https://sepolia.basescan.org",
    nativeCurrency: {
      name: "Ether",
      symbol: "ETH",
      decimals: 18
    },
    usdc: {
      address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      symbol: "USDC",
      decimals: 6,
      eip712Name: "USDC",
      eip712Version: "2"
    },
    smartWallet: CANONICAL_BASE_SMART_WALLET
  }
};

export const EIP1967_IMPLEMENTATION_SLOT: Hex =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

export const EIP1967_BEACON_SLOT: Hex =
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";

export const EIP1271_MAGIC_VALUE: Hex = "0x1626ba7e";
export const EIP1271_SELECTOR: Hex = "0x1626ba7e";
export const ERC20_BALANCE_OF_SELECTOR: Hex = "0x70a08231";

export const ERC8021_MARKER_HEX = "80218021802180218021802180218021";
export const ERC8021_MARKER: Hex = `0x${ERC8021_MARKER_HEX}`;
export const ERC8021_SCHEMA_CANONICAL = 0x00;

export const ZERO_ADDRESS: Address =
  "0x0000000000000000000000000000000000000000";

export const ZERO_BYTES32: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

export const DEFAULT_MIN_ETH_WEI = 200_000_000_000_000n; // 0.0002 ETH on Base L2

export function getBaseNetwork(network: BaseNetworkId | string): BaseNetworkConfig {
  const normalized = network.toLowerCase().trim();
  if (normalized === "mainnet" || normalized === "base" || normalized === "8453" || normalized === "eip155:8453") {
    return BASE_NETWORKS.mainnet;
  }
  if (normalized === "sepolia" || normalized === "base-sepolia" || normalized === "84532" || normalized === "eip155:84532") {
    return BASE_NETWORKS.sepolia;
  }
  throw new Error(`Unsupported Base network "${network}". Expected "mainnet" (8453) or "sepolia" (84532).`);
}
