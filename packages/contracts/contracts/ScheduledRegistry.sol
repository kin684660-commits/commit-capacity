// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CommitmentRegistry} from "./CommitmentRegistry.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Local-EVM-only, non-redeemable credit. The service sponsors one isolated
/// buyer address per order, never approves public wallets or real ERC-20s.
contract SandboxCredit is ERC20 {
    address public immutable issuer;
    address public registry;
    mapping(address => bool) public issued;
    constructor() ERC20("Commit Sandbox", "tCOM") {
        require(block.chainid == 31337, "LOCAL_ONLY");
        issuer = msg.sender;
    }
    function decimals() public pure override returns (uint8) { return 6; }
    function initialize(address reg, address primary, address backup) external {
        require(msg.sender == issuer && registry == address(0) && reg != address(0), "INIT");
        registry = reg;
        _mint(primary, 10000e6);
        _mint(backup, 10000e6);
    }
    function fund(address account, uint256 amount) external {
        require(msg.sender == registry && !issued[account] && amount <= 1e6, "CREDIT");
        issued[account] = true;
        _mint(account, 1e6);
        _approve(account, registry, amount);
    }
}

/// Isolated scheduling extension. No changes to the deployed X Layer registry.
/// It shares the original EIP-712 types, collateral accounting and penalty rules.
contract ScheduledRegistry is CommitmentRegistry {
    address public immutable p;
    address public immutable b;
    uint256 public constant BUCKET = 15;
    uint256 public constant CAPACITY = 20;
    uint256 public constant LANES = 6;
    // Both providers are exclusively reserved as one pair. Sold history is
    // never cleared early: settlement cannot resell part of the same window.
    mapping(uint256 => uint256) public sold;
    mapping(uint256 => uint256) public lanes;
    // A pair offers only audited adapters. A zero rate suspends new sales.
    // Capacity is shared across all classes, not counted once per endpoint.
    mapping(address => mapping(bytes32 => uint256)) public rates;
    mapping(address => uint256) public capacity;
    mapping(address => uint256) public parallel;
    event Offered(address indexed provider, uint256 units, uint256 simultaneous, uint256[3] prices);
    event CapacityReserved(uint256 indexed start, uint256 end, uint256 units);
    event DeliverySettled(uint256 indexed id, bytes32 evidenceHash, uint256 buyerPaid, uint256 received);
    constructor(address credit, address judge, address primary, address backup)
        CommitmentRegistry(credit, judge, msg.sender, 120) {
        require(block.chainid == 31337 && primary != address(0) && backup != address(0) && primary != backup && primary != judge && backup != judge, "CONFIG");
        p = primary;
        b = backup;
    }

    /// Publish the price of each registered adapter (search, papers, market).
    /// No external URL, callback or arbitrary bytecode enters the registry.
    function offer(uint256 units, uint256 simultaneous, uint256[3] calldata prices) external {
        require(msg.sender == p || msg.sender == b, "PROVIDER");
        require(units > 0 && units <= CAPACITY && simultaneous > 0 && simultaneous <= LANES, "LIMIT");
        for (uint256 i = 0; i < 3; ++i) {
            require(prices[i] <= 30000 && prices[i] % 1000 == 0, "RATE");
        }
        capacity[msg.sender] = units;
        parallel[msg.sender] = simultaneous;
        rates[msg.sender][keccak256("search")] = prices[0];
        rates[msg.sender][keccak256("papers")] = prices[1];
        rates[msg.sender][keccak256("market")] = prices[2];
        emit Offered(msg.sender, units, simultaneous, prices);
    }

    function reserveFor(
        address buyer, uint256 reservationId, uint256 nonce, uint256 deadline,
        Terms calldata terms, Sigs calldata signatures
    ) external nonReentrant whenNotPaused returns (uint256) {
        return _create(buyer, reservationId, nonce, deadline, p, b, terms, signatures);
    }

    function _admit(address buyer, address primary, address backup, Terms calldata t) internal override {
        require(msg.sender == verifier && p == primary && b == backup, "PAIR");
        bytes32 key = keccak256(bytes(t.serviceClass));
        require(keccak256(bytes(t.schemaVersion)) == keccak256("search.v2")
            && t.unitPrice > 0 && t.unitPrice == rates[p][key] && t.unitPrice == rates[b][key], "OFFER");
        require(t.start > block.timestamp && t.start <= block.timestamp + 7 days + BUCKET && t.start % BUCKET == 0 && t.end % BUCKET == 0
            && t.end - t.start >= 30 && t.end - t.start <= 900 && t.quantity <= 20, "SLOT");
        require(t.maxAttempts == 2 && t.maxConcurrency == 1 && t.minIntervalMs == 1000
            && t.attemptTimeoutMs >= 1000 && t.attemptTimeoutMs <= 8000
            && uint256(t.end - t.start) * 1000 >= 2000 + t.quantity * (uint256(t.attemptTimeoutMs) * 2 + 1000), "SLA");
        require(t.primaryReservationFee == 20000 && t.backupReservationFee == 20000
            && t.bondPerProvider == 100000 && t.penaltyPerAttempt == 20000
            && t.unitPrice > 0 && t.unitPrice <= 30000, "PRICE");
        uint256 units = capacity[p] < capacity[b] ? capacity[p] : capacity[b];
        uint256 simultaneous = parallel[p] < parallel[b] ? parallel[p] : parallel[b];
        for (uint256 s = t.start; s < t.end; s += BUCKET) {
            sold[s] += t.quantity;
            lanes[s]++;
            require(sold[s] <= units && lanes[s] <= simultaneous, "NO_CAPACITY");
        }
        SandboxCredit(address(token)).fund(buyer,
            t.quantity * t.unitPrice + t.primaryReservationFee + t.backupReservationFee);
        emit CapacityReserved(t.start, t.end, t.quantity);
    }

    // An attestation without the signed delivery digest is never payable.
    // User review/appeal is an off-chain policy. The verifier is still trusted.
    function _applyCheckpoint(Checkpoint calldata cp, bytes calldata sig, bool ownerRoute) internal override {
        Commitment storage c = commitments[cp.commitmentId];
        require(!ownerRoute && msg.sender == verifier && cp.purpose == PURPOSE_CLOSE && cp.evidenceHash != bytes32(0), "REPORT");
        require(block.timestamp >= c.start && cp.breachPrimary <= c.totalUnits && cp.breachBackup <= c.totalUnits
            && cp.successPrimary + cp.breachPrimary <= c.totalUnits
            && cp.successBackup + cp.breachBackup <= c.totalUnits, "COUNTS");
        super._applyCheckpoint(cp, sig, false);
    }

    function finish(Checkpoint calldata cp, bytes calldata sig) external nonReentrant {
        uint256 id = cp.commitmentId;
        _applyCheckpoint(cp, sig, false);
        Commitment storage c = commitments[id];
        _settle(id, c);
        uint256 amount = claimable[c.owner];
        if (amount != 0) _pay(c.owner);
        emit DeliverySettled(id, cp.evidenceHash, c.totalUnits * c.unitPrice + 40000, amount);
    }
    function readOrder(uint256 id) external view returns (Commitment memory) {
        return commitments[id];
    }
}
