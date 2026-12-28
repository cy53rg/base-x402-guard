// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title BaseAgentSpendGuard
 * @notice Non-custodial on-chain spend policy registry for autonomous AI agents on Base.
 *         Enforces per-transaction USDC caps, rolling 24-hour spend caps, policy expiry,
 *         optional recipient allowlists, and unique non-zero paymentRef replay protection.
 *         This contract never holds ETH or ERC-20 tokens.
 */
contract BaseAgentSpendGuard {
    uint256 public constant ROLLING_WINDOW_SECONDS = 1 days;

    bytes32 public constant REASON_OK = bytes32(0);
    bytes32 public constant REASON_POLICY_INACTIVE = keccak256("POLICY_INACTIVE");
    bytes32 public constant REASON_POLICY_EXPIRED = keccak256("POLICY_EXPIRED");
    bytes32 public constant REASON_ZERO_RECIPIENT = keccak256("ZERO_RECIPIENT");
    bytes32 public constant REASON_RECIPIENT_NOT_ALLOWED = keccak256("RECIPIENT_NOT_ALLOWED");
    bytes32 public constant REASON_ZERO_AMOUNT = keccak256("ZERO_AMOUNT");
    bytes32 public constant REASON_PER_TX_CAP_EXCEEDED = keccak256("PER_TX_CAP_EXCEEDED");
    bytes32 public constant REASON_DAILY_CAP_EXCEEDED = keccak256("DAILY_CAP_EXCEEDED");
    bytes32 public constant REASON_ZERO_PAYMENT_REF = keccak256("ZERO_PAYMENT_REF");
    bytes32 public constant REASON_PAYMENT_REF_REPLAYED = keccak256("PAYMENT_REF_REPLAYED");

    error Unauthorized();
    error InvalidAgentAddress();
    error InvalidCapConfiguration();
    error PolicyInactive();
    error PolicyExpired();
    error ZeroRecipient();
    error RecipientNotAllowed();
    error ZeroAmount();
    error PerTxCapExceeded();
    error DailyCapExceeded();
    error ZeroPaymentRef();
    error PaymentRefAlreadyUsed();
    error NonCustodialContract();

    receive() external payable {
        revert NonCustodialContract();
    }

    fallback() external payable {
        revert NonCustodialContract();
    }

    struct SpendPolicy {
        address owner;
        uint128 maxPerTxUsdc;
        uint128 maxDailyUsdc;
        uint64 expiresAt;
        uint64 windowStart;
        uint128 windowSpent;
        bool enforceAllowlist;
        bool active;
    }

    mapping(address => SpendPolicy) private _policies;
    mapping(address => mapping(address => bool)) public isRecipientAllowed;
    mapping(address => mapping(bytes32 => bool)) public consumedPaymentRefs;

    event PolicyConfigured(
        address indexed agent,
        address indexed owner,
        uint128 maxPerTxUsdc,
        uint128 maxDailyUsdc,
        uint64 expiresAt,
        bool enforceAllowlist,
        bool active
    );

    event PolicyStatusUpdated(address indexed agent, bool active);
    event RecipientAllowlistUpdated(address indexed agent, address indexed recipient, bool allowed);
    event SpendRecorded(
        address indexed agent,
        address indexed recipient,
        uint256 amountUsdc,
        bytes32 indexed paymentRef,
        uint256 windowSpentUsdc,
        uint64 windowStart
    );

    modifier onlyPolicyOwner(address agent) {
        SpendPolicy storage policy = _policies[agent];
        if (policy.owner == address(0) || msg.sender != policy.owner) {
            revert Unauthorized();
        }
        _;
    }

    /**
     * @notice Creates or updates a spend policy for an agent address.
     *         If no policy exists yet, msg.sender becomes the policy owner.
     */
    function configurePolicy(
        address agent,
        uint128 maxPerTxUsdc,
        uint128 maxDailyUsdc,
        uint64 expiresAt,
        bool enforceAllowlist,
        bool active
    ) external {
        if (agent == address(0)) {
            revert InvalidAgentAddress();
        }
        if (maxPerTxUsdc == 0 || maxDailyUsdc == 0 || maxPerTxUsdc > maxDailyUsdc) {
            revert InvalidCapConfiguration();
        }

        SpendPolicy storage policy = _policies[agent];
        if (policy.owner == address(0)) {
            policy.owner = msg.sender;
            policy.windowStart = uint64(block.timestamp);
            policy.windowSpent = 0;
        } else if (policy.owner != msg.sender) {
            revert Unauthorized();
        }

        policy.maxPerTxUsdc = maxPerTxUsdc;
        policy.maxDailyUsdc = maxDailyUsdc;
        policy.expiresAt = expiresAt;
        policy.enforceAllowlist = enforceAllowlist;
        policy.active = active;

        emit PolicyConfigured(
            agent,
            policy.owner,
            maxPerTxUsdc,
            maxDailyUsdc,
            expiresAt,
            enforceAllowlist,
            active
        );
    }

    /**
     * @notice Pauses or resumes an existing agent spend policy.
     */
    function setPolicyActive(address agent, bool active) external onlyPolicyOwner(agent) {
        _policies[agent].active = active;
        emit PolicyStatusUpdated(agent, active);
    }

    /**
     * @notice Updates a single recipient allowlist entry for an agent.
     */
    function setRecipientAllowed(
        address agent,
        address recipient,
        bool allowed
    ) external onlyPolicyOwner(agent) {
        if (recipient == address(0)) {
            revert ZeroRecipient();
        }
        isRecipientAllowed[agent][recipient] = allowed;
        emit RecipientAllowlistUpdated(agent, recipient, allowed);
    }

    /**
     * @notice Updates multiple recipient allowlist entries in one transaction.
     */
    function setRecipientsAllowedBatch(
        address agent,
        address[] calldata recipients,
        bool allowed
    ) external onlyPolicyOwner(agent) {
        uint256 len = recipients.length;
        for (uint256 i = 0; i < len; ) {
            address recipient = recipients[i];
            if (recipient == address(0)) {
                revert ZeroRecipient();
            }
            isRecipientAllowed[agent][recipient] = allowed;
            emit RecipientAllowlistUpdated(agent, recipient, allowed);
            unchecked {
                ++i;
            }
        }
    }

    /**
     * @notice Returns the full spend policy record for an agent.
     */
    function getPolicy(address agent) external view returns (SpendPolicy memory) {
        return _policies[agent];
    }

    /**
     * @notice Returns the current 24-hour spent amount and remaining allowance for an agent.
     */
    function getRollingWindowUsage(
        address agent
    ) external view returns (uint256 spentUsdc, uint256 remainingUsdc, uint64 windowStart) {
        SpendPolicy storage policy = _policies[agent];
        if (policy.owner == address(0)) {
            return (0, 0, 0);
        }
        if (block.timestamp >= uint256(policy.windowStart) + ROLLING_WINDOW_SECONDS) {
            return (0, policy.maxDailyUsdc, uint64(block.timestamp));
        }
        uint256 spent = policy.windowSpent;
        uint256 remaining = spent >= policy.maxDailyUsdc ? 0 : policy.maxDailyUsdc - spent;
        return (spent, remaining, policy.windowStart);
    }

    /**
     * @notice Pure view preflight check for whether a proposed spend passes all policy guards.
     */
    function checkSpend(
        address agent,
        address recipient,
        uint256 amountUsdc,
        bytes32 paymentRef
    ) public view returns (bool allowed, bytes32 reasonCode) {
        SpendPolicy storage policy = _policies[agent];

        if (policy.owner == address(0) || !policy.active) {
            return (false, REASON_POLICY_INACTIVE);
        }
        if (policy.expiresAt != 0 && block.timestamp > policy.expiresAt) {
            return (false, REASON_POLICY_EXPIRED);
        }
        if (recipient == address(0)) {
            return (false, REASON_ZERO_RECIPIENT);
        }
        if (policy.enforceAllowlist && !isRecipientAllowed[agent][recipient]) {
            return (false, REASON_RECIPIENT_NOT_ALLOWED);
        }
        if (amountUsdc == 0) {
            return (false, REASON_ZERO_AMOUNT);
        }
        if (amountUsdc > policy.maxPerTxUsdc) {
            return (false, REASON_PER_TX_CAP_EXCEEDED);
        }
        if (paymentRef == bytes32(0)) {
            return (false, REASON_ZERO_PAYMENT_REF);
        }
        if (consumedPaymentRefs[agent][paymentRef]) {
            return (false, REASON_PAYMENT_REF_REPLAYED);
        }

        uint256 effectiveSpent = block.timestamp >= uint256(policy.windowStart) + ROLLING_WINDOW_SECONDS
            ? 0
            : uint256(policy.windowSpent);

        if (effectiveSpent + amountUsdc > policy.maxDailyUsdc) {
            return (false, REASON_DAILY_CAP_EXCEEDED);
        }

        return (true, REASON_OK);
    }

    /**
     * @notice Atomically verifies policy limits, marks paymentRef consumed, and updates 24h usage.
     *         Callable only by the agent address or the policy owner.
     */
    function recordSpend(
        address agent,
        address recipient,
        uint256 amountUsdc,
        bytes32 paymentRef
    ) external {
        SpendPolicy storage policy = _policies[agent];
        if (policy.owner == address(0)) {
            revert PolicyInactive();
        }
        if (msg.sender != agent && msg.sender != policy.owner) {
            revert Unauthorized();
        }
        if (!policy.active) {
            revert PolicyInactive();
        }
        if (policy.expiresAt != 0 && block.timestamp > policy.expiresAt) {
            revert PolicyExpired();
        }
        if (recipient == address(0)) {
            revert ZeroRecipient();
        }
        if (policy.enforceAllowlist && !isRecipientAllowed[agent][recipient]) {
            revert RecipientNotAllowed();
        }
        if (amountUsdc == 0) {
            revert ZeroAmount();
        }
        if (amountUsdc > policy.maxPerTxUsdc) {
            revert PerTxCapExceeded();
        }
        if (paymentRef == bytes32(0)) {
            revert ZeroPaymentRef();
        }
        if (consumedPaymentRefs[agent][paymentRef]) {
            revert PaymentRefAlreadyUsed();
        }

        if (block.timestamp >= uint256(policy.windowStart) + ROLLING_WINDOW_SECONDS) {
            policy.windowStart = uint64(block.timestamp);
            policy.windowSpent = 0;
        }

        uint256 nextSpent = uint256(policy.windowSpent) + amountUsdc;
        if (nextSpent > policy.maxDailyUsdc) {
            revert DailyCapExceeded();
        }

        policy.windowSpent = uint128(nextSpent);
        consumedPaymentRefs[agent][paymentRef] = true;

        emit SpendRecorded(
            agent,
            recipient,
            amountUsdc,
            paymentRef,
            nextSpent,
            policy.windowStart
        );
    }
}
