import { formatEther, formatUnits, getAddress, isAddress, padHex, type Address, type Hex } from "viem";
import {
  DEFAULT_MIN_ETH_WEI,
  EIP1271_MAGIC_VALUE,
  EIP1271_SELECTOR,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  ERC20_BALANCE_OF_SELECTOR,
  ZERO_ADDRESS,
  getBaseNetwork,
  type BaseNetworkConfig,
  type BaseNetworkId
} from "./constants.js";

export type RpcCallFn = (method: string, params?: unknown[]) => Promise<unknown>;

export interface BasePreflightOptions {
  rpcUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  rpcCall?: RpcCallFn;
}

export interface NetworkPreflightResult {
  ok: boolean;
  network: BaseNetworkId;
  name: string;
  caip2: string;
  rpcUrl: string;
  expectedChainId: number;
  actualChainId: number;
  chainIdMatches: boolean;
  blockNumber: string;
  gasPriceWei: string;
  gasPriceGwei: string;
  maxPriorityFeePerGasWei: string | null;
  usdcAddress: Address;
  latencyMs: number;
  warnings: string[];
}

export type ProxyKind = "none" | "eip1967-transparent-or-uups" | "eip1967-beacon" | "eip1167-minimal-clone";

export interface ContractPreflightResult {
  ok: boolean;
  network: BaseNetworkId;
  caip2: string;
  chainId: number;
  address: Address;
  isContract: boolean;
  bytecodeSizeBytes: number;
  proxyKind: ProxyKind;
  implementationAddress: Address | null;
  beaconAddress: Address | null;
  isCoinbaseSmartWallet: boolean;
  eip1271Supported: boolean;
  eip1271ProbeDetail: string;
  warnings: string[];
}

export type BaseWalletType = "eoa" | "coinbase-smart-wallet" | "eip1271-smart-wallet" | "contract";

export interface WalletPreflightOptions extends BasePreflightOptions {
  minEthWei?: bigint | string;
  requiredUsdcAtomic?: bigint | string;
}

export interface WalletPreflightResult {
  ok: boolean;
  network: BaseNetworkId;
  caip2: string;
  chainId: number;
  address: Address;
  walletType: BaseWalletType;
  isSmartWallet: boolean;
  isCoinbaseSmartWallet: boolean;
  eip1271Supported: boolean;
  implementationAddress: Address | null;
  ethBalanceWei: string;
  ethBalanceFormatted: string;
  minEthWei: string;
  gasReady: boolean;
  usdcAddress: Address;
  usdcBalanceAtomic: string;
  usdcBalanceFormatted: string;
  requiredUsdcAtomic: string | null;
  usdcReady: boolean;
  warnings: string[];
}

function createJsonRpcCaller(rpcUrl: string, timeoutMs: number, fetchImpl: typeof fetch): RpcCallFn {
  let idCounter = 1;
  return async (method: string, params: unknown[] = []): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(rpcUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: idCounter++,
          method,
          params
        }),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`RPC HTTP ${response.status} from ${rpcUrl} on ${method}`);
      }
      const json = (await response.json()) as { result?: unknown; error?: { code?: number; message?: string } };
      if (json.error) {
        throw new Error(`RPC error (${json.error.code ?? "unknown"}) on ${method}: ${json.error.message ?? "unknown error"}`);
      }
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  };
}

function resolveRpc(network: BaseNetworkConfig, options?: BasePreflightOptions): { rpcUrl: string; rpcCall: RpcCallFn } {
  const rpcUrl = options?.rpcUrl ?? network.rpcUrl;
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const rpcCall = options?.rpcCall ?? createJsonRpcCaller(rpcUrl, timeoutMs, fetchImpl);
  return { rpcUrl, rpcCall };
}

function hexToBigIntSafe(value: unknown, fallback = 0n): bigint {
  if (typeof value !== "string" || !value.startsWith("0x")) {
    return fallback;
  }
  if (value === "0x" || value === "0x0") {
    return 0n;
  }
  return BigInt(value);
}

function extractSlotAddress(slotValue: unknown): Address | null {
  if (typeof slotValue !== "string" || !slotValue.startsWith("0x")) {
    return null;
  }
  const clean = slotValue.slice(2).padStart(64, "0");
  if (clean.length < 40) {
    return null;
  }
  const candidate = `0x${clean.slice(-40)}` as Address;
  if (candidate.toLowerCase() === ZERO_ADDRESS) {
    return null;
  }
  return getAddress(candidate);
}

function extractEip1167Implementation(bytecode: string): Address | null {
  const lower = bytecode.toLowerCase();
  const prefix = "0x363d3d373d3d3d363d73";
  const suffix = "5af43d82803e903d91602b57fd5bf3";
  if (lower.startsWith(prefix) && lower.endsWith(suffix) && lower.length === prefix.length + 40 + suffix.length) {
    const addr = `0x${lower.slice(prefix.length, prefix.length + 40)}`;
    if (isAddress(addr)) {
      return getAddress(addr);
    }
  }
  return null;
}

function encodeBalanceOfCall(owner: Address): Hex {
  const stripped = owner.toLowerCase().slice(2).padStart(64, "0");
  return `${ERC20_BALANCE_OF_SELECTOR}${stripped}` as Hex;
}

function encodeEip1271ProbeCall(): Hex {
  // isValidSignature(bytes32(0), bytes(""))
  // selector (4) + hash (32) + offset=0x40 (32) + length=0 (32)
  const zeroWord = "0".repeat(64);
  const offsetWord = padHex("0x40", { size: 32 }).slice(2);
  return `${EIP1271_SELECTOR}${zeroWord}${offsetWord}${zeroWord}` as Hex;
}

async function detectEip1271(
  rpcCall: RpcCallFn,
  target: Address,
  bytecode: string,
  implementationBytecode: string | null,
  isCoinbaseSmartWallet: boolean
): Promise<{ supported: boolean; detail: string }> {
  if (isCoinbaseSmartWallet) {
    return {
      supported: true,
      detail: "Matched canonical Coinbase Smart Wallet v1 implementation (native EIP-1271 support)"
    };
  }

  const selectorBare = EIP1271_SELECTOR.slice(2).toLowerCase();
  const bytecodeHasSelector =
    bytecode.toLowerCase().includes(selectorBare) ||
    (implementationBytecode ? implementationBytecode.toLowerCase().includes(selectorBare) : false);

  try {
    const rawResult = await rpcCall("eth_call", [
      { to: target, data: encodeEip1271ProbeCall() },
      "latest"
    ]);
    if (typeof rawResult === "string" && rawResult.startsWith("0x")) {
      const normalized = rawResult.toLowerCase();
      if (normalized.startsWith(EIP1271_MAGIC_VALUE)) {
        return {
          supported: true,
          detail: "Returned EIP-1271 magic value 0x1626ba7e on probe"
        };
      }
      if (normalized.length === 66) {
        return {
          supported: true,
          detail: `Implemented isValidSignature(bytes32,bytes) returning 32-byte rejection word (${normalized.slice(0, 10)})`
        };
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (bytecodeHasSelector) {
      return {
        supported: true,
        detail: `Bytecode contains 0x1626ba7e selector; probe reverted on empty signature (${message})`
      };
    }
    return {
      supported: false,
      detail: `No EIP-1271 selector detected and probe reverted (${message})`
    };
  }

  if (bytecodeHasSelector) {
    return {
      supported: true,
      detail: "Bytecode contains EIP-1271 selector 0x1626ba7e"
    };
  }

  return {
    supported: false,
    detail: "Contract does not expose EIP-1271 isValidSignature(bytes32,bytes)"
  };
}

export async function preflightBaseNetwork(
  networkId: BaseNetworkId | string = "mainnet",
  options?: BasePreflightOptions
): Promise<NetworkPreflightResult> {
  const network = getBaseNetwork(networkId);
  const { rpcUrl, rpcCall } = resolveRpc(network, options);
  const warnings: string[] = [];
  const start = Date.now();

  const [chainIdHex, blockNumberHex, gasPriceHex, priorityFeeHex] = await Promise.all([
    rpcCall("eth_chainId"),
    rpcCall("eth_blockNumber"),
    rpcCall("eth_gasPrice"),
    rpcCall("eth_maxPriorityFeePerGas").catch(() => null)
  ]);

  const latencyMs = Date.now() - start;
  const actualChainId = Number(hexToBigIntSafe(chainIdHex, -1n));
  const chainIdMatches = actualChainId === network.chainId;
  const blockNumber = hexToBigIntSafe(blockNumberHex, 0n);
  const gasPriceWei = hexToBigIntSafe(gasPriceHex, 0n);
  const priorityFeeWei = priorityFeeHex ? hexToBigIntSafe(priorityFeeHex, 0n) : null;

  if (!chainIdMatches) {
    warnings.push(`RPC chainId mismatch: expected ${network.chainId} (${network.caip2}), got ${actualChainId}`);
  }
  if (blockNumber <= 0n) {
    warnings.push("RPC returned block height 0");
  }

  return {
    ok: chainIdMatches && blockNumber > 0n,
    network: network.id,
    name: network.name,
    caip2: network.caip2,
    rpcUrl,
    expectedChainId: network.chainId,
    actualChainId,
    chainIdMatches,
    blockNumber: blockNumber.toString(),
    gasPriceWei: gasPriceWei.toString(),
    gasPriceGwei: formatUnits(gasPriceWei, 9),
    maxPriorityFeePerGasWei: priorityFeeWei !== null ? priorityFeeWei.toString() : null,
    usdcAddress: network.usdc.address,
    latencyMs,
    warnings
  };
}

export async function preflightBaseContract(
  addressInput: string,
  networkId: BaseNetworkId | string = "mainnet",
  options?: BasePreflightOptions
): Promise<ContractPreflightResult> {
  if (!isAddress(addressInput)) {
    throw new Error(`Invalid Base EVM address: "${addressInput}"`);
  }
  const address = getAddress(addressInput);
  const network = getBaseNetwork(networkId);
  const { rpcCall } = resolveRpc(network, options);
  const warnings: string[] = [];

  const [chainIdHex, codeRaw, implSlotRaw, beaconSlotRaw] = await Promise.all([
    rpcCall("eth_chainId"),
    rpcCall("eth_getCode", [address, "latest"]),
    rpcCall("eth_getStorageAt", [address, EIP1967_IMPLEMENTATION_SLOT, "latest"]),
    rpcCall("eth_getStorageAt", [address, EIP1967_BEACON_SLOT, "latest"])
  ]);

  const actualChainId = Number(hexToBigIntSafe(chainIdHex, -1n));
  if (actualChainId !== network.chainId) {
    warnings.push(`RPC chainId mismatch: expected ${network.chainId}, got ${actualChainId}`);
  }

  const bytecode = typeof codeRaw === "string" ? codeRaw : "0x";
  const isContract = bytecode !== "0x" && bytecode.length > 2;
  const bytecodeSizeBytes = isContract ? (bytecode.length - 2) / 2 : 0;

  let proxyKind: ProxyKind = "none";
  let implementationAddress = extractSlotAddress(implSlotRaw);
  const beaconAddress = extractSlotAddress(beaconSlotRaw);

  if (implementationAddress) {
    proxyKind = "eip1967-transparent-or-uups";
  } else if (beaconAddress) {
    proxyKind = "eip1967-beacon";
  } else if (isContract) {
    const cloneImpl = extractEip1167Implementation(bytecode);
    if (cloneImpl) {
      proxyKind = "eip1167-minimal-clone";
      implementationAddress = cloneImpl;
    }
  }

  let implementationBytecode: string | null = null;
  if (implementationAddress) {
    const implCodeRaw = await rpcCall("eth_getCode", [implementationAddress, "latest"]).catch(() => "0x");
    if (typeof implCodeRaw === "string" && implCodeRaw.length > 2) {
      implementationBytecode = implCodeRaw;
    } else {
      warnings.push(`Proxy implementation ${implementationAddress} has no deployed bytecode`);
    }
  }

  const isCoinbaseSmartWallet =
    address.toLowerCase() === network.smartWallet.coinbaseImplementationV1.toLowerCase() ||
    (implementationAddress !== null &&
      implementationAddress.toLowerCase() === network.smartWallet.coinbaseImplementationV1.toLowerCase());

  let eip1271Supported = false;
  let eip1271ProbeDetail = "Address is an EOA (no contract bytecode)";

  if (isContract) {
    const probe = await detectEip1271(
      rpcCall,
      address,
      bytecode,
      implementationBytecode,
      isCoinbaseSmartWallet
    );
    eip1271Supported = probe.supported;
    eip1271ProbeDetail = probe.detail;
  } else {
    warnings.push("Target address has no deployed bytecode (EOA or undeployed counterfactual address)");
  }

  return {
    ok: actualChainId === network.chainId && isContract,
    network: network.id,
    caip2: network.caip2,
    chainId: actualChainId,
    address,
    isContract,
    bytecodeSizeBytes,
    proxyKind,
    implementationAddress,
    beaconAddress,
    isCoinbaseSmartWallet,
    eip1271Supported,
    eip1271ProbeDetail,
    warnings
  };
}

export async function preflightBaseWallet(
  addressInput: string,
  networkId: BaseNetworkId | string = "mainnet",
  options?: WalletPreflightOptions
): Promise<WalletPreflightResult> {
  if (!isAddress(addressInput)) {
    throw new Error(`Invalid Base wallet address: "${addressInput}"`);
  }
  const address = getAddress(addressInput);
  const network = getBaseNetwork(networkId);
  const { rpcCall } = resolveRpc(network, options);
  const warnings: string[] = [];

  const minEthWei =
    options?.minEthWei !== undefined ? BigInt(options.minEthWei) : DEFAULT_MIN_ETH_WEI;
  const requiredUsdcAtomic =
    options?.requiredUsdcAtomic !== undefined ? BigInt(options.requiredUsdcAtomic) : null;

  const [chainIdHex, ethBalanceHex, usdcBalanceHex, contractInfo] = await Promise.all([
    rpcCall("eth_chainId"),
    rpcCall("eth_getBalance", [address, "latest"]),
    rpcCall("eth_call", [
      { to: network.usdc.address, data: encodeBalanceOfCall(address) },
      "latest"
    ]).catch(() => "0x0"),
    preflightBaseContract(address, network.id, options)
  ]);

  const actualChainId = Number(hexToBigIntSafe(chainIdHex, -1n));
  if (actualChainId !== network.chainId) {
    warnings.push(`RPC chainId mismatch: expected ${network.chainId}, got ${actualChainId}`);
  }

  const ethBalanceWei = hexToBigIntSafe(ethBalanceHex, 0n);
  const usdcBalanceAtomic = hexToBigIntSafe(usdcBalanceHex, 0n);

  let walletType: BaseWalletType = "eoa";
  if (contractInfo.isCoinbaseSmartWallet) {
    walletType = "coinbase-smart-wallet";
  } else if (contractInfo.isContract && contractInfo.eip1271Supported) {
    walletType = "eip1271-smart-wallet";
  } else if (contractInfo.isContract) {
    walletType = "contract";
  }

  const isSmartWallet = walletType === "coinbase-smart-wallet" || walletType === "eip1271-smart-wallet";
  const gasReady = ethBalanceWei >= minEthWei;
  const usdcReady = requiredUsdcAtomic === null ? true : usdcBalanceAtomic >= requiredUsdcAtomic;

  if (!gasReady) {
    if (isSmartWallet) {
      warnings.push(
        `ETH balance (${formatEther(ethBalanceWei)} ETH) is below ${formatEther(minEthWei)} ETH; use an ERC-4337 Paymaster if sponsoring gas for this smart wallet`
      );
    } else {
      warnings.push(
        `ETH balance (${formatEther(ethBalanceWei)} ETH) is below gas readiness threshold (${formatEther(minEthWei)} ETH)`
      );
    }
  }

  if (!usdcReady && requiredUsdcAtomic !== null) {
    warnings.push(
      `USDC balance (${formatUnits(usdcBalanceAtomic, 6)} USDC) is below required amount (${formatUnits(requiredUsdcAtomic, 6)} USDC)`
    );
  }

  if (walletType === "contract") {
    warnings.push("Wallet address is a smart contract without detected EIP-1271 support; off-chain EIP-3009 signing may fail");
  }

  const ok =
    actualChainId === network.chainId &&
    usdcReady &&
    (gasReady || isSmartWallet) &&
    walletType !== "contract";

  return {
    ok,
    network: network.id,
    caip2: network.caip2,
    chainId: actualChainId,
    address,
    walletType,
    isSmartWallet,
    isCoinbaseSmartWallet: contractInfo.isCoinbaseSmartWallet,
    eip1271Supported: contractInfo.eip1271Supported,
    implementationAddress: contractInfo.implementationAddress,
    ethBalanceWei: ethBalanceWei.toString(),
    ethBalanceFormatted: formatEther(ethBalanceWei),
    minEthWei: minEthWei.toString(),
    gasReady,
    usdcAddress: network.usdc.address,
    usdcBalanceAtomic: usdcBalanceAtomic.toString(),
    usdcBalanceFormatted: formatUnits(usdcBalanceAtomic, 6),
    requiredUsdcAtomic: requiredUsdcAtomic !== null ? requiredUsdcAtomic.toString() : null,
    usdcReady,
    warnings
  };
}
