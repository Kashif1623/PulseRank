// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {EIP712Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/cryptography/EIP712Upgradeable.sol";
import {PulseCardRegistry} from "../../records/PulseCardRegistry.sol";
import {PulseReceiptRegistry} from "../../records/PulseReceiptRegistry.sol";

// ───────────────────────── ERC-1271 mocks ─────────────────────────

/// @dev Contract wallet whose single authorised signer is an EOA.
contract Mock1271Wallet {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        if (sig.length == 65) {
            bytes32 r = bytes32(sig[0:32]);
            bytes32 s = bytes32(sig[32:64]);
            uint8 v = uint8(sig[64]);
            address rec = ecrecover(h, v, r, s);
            if (rec != address(0) && rec == signer) return 0x1626ba7e;
        }
        return 0xffffffff;
    }
}

/// @dev Always answers with a wrong magic value.
contract Mock1271WrongMagic {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0xdeadbeef;
    }
}

/// @dev Always reverts.
contract Mock1271Reverting {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        revert("nope");
    }
}

/// @dev Tries to mutate state while "validating"; a STATICCALL must make that fail.
contract Mock1271StateWriter {
    uint256 public counter;

    function isValidSignature(bytes32, bytes calldata) external returns (bytes4) {
        counter += 1;
        return 0x1626ba7e;
    }
}

/// @dev Contract with code but no ERC-1271 interface and no UUPS interface.
contract CodeOnly {
    uint256 public x;

    function bump() external {
        x++;
    }
}

// ───────────────────── V2 (inherits V1, appends after gap) ─────────────────────

contract PulseCardRegistryV2 is PulseCardRegistry {
    uint256 public extra;

    function initializeV2(uint256 x) external reinitializer(2) {
        extra = x;
    }

    function setExtra(uint256 x) external onlyOwner {
        extra = x;
    }

    function version2() external pure returns (uint256) {
        return 2;
    }
}

contract PulseReceiptRegistryV2 is PulseReceiptRegistry {
    uint256 public extra;

    function initializeV2(uint256 x) external reinitializer(2) {
        extra = x;
    }

    function setExtra(uint256 x) external onlyOwner {
        extra = x;
    }

    function version2() external pure returns (uint256) {
        return 2;
    }
}

// ───────────── V2 "gap" mirrors: same layout, new fields consume gap slots ─────────────

contract CardGapV2 is Initializable, UUPSUpgradeable, Ownable2StepUpgradeable {
    struct Schema {
        bool active;
        string uri;
        uint64 addedAt;
    }

    struct CardRecord {
        uint64 version;
        uint64 publishedAt;
        bytes32 schemaId;
        bool revoked;
        bytes metadata;
    }

    uint256 public upgradeDelay;
    address public proposedImplementation;
    uint256 public upgradeEffectiveAt;
    mapping(bytes32 => Schema) public schemas;
    mapping(address => mapping(bytes32 => CardRecord)) public cards;
    mapping(address => bytes32) public currentCardHash;
    mapping(address => uint64) public minValidVersion;
    // ---- new fields consuming the V1 gap (50 -> 48) ----
    uint256 public newField;
    mapping(address => uint256) public newMap;
    uint256[48] private __gap;

    constructor() {
        _disableInitializers();
    }

    function setNew(uint256 f, address who, uint256 v) external {
        newField = f;
        newMap[who] = v;
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}
}

contract ReceiptGapV2 is Initializable, UUPSUpgradeable, Ownable2StepUpgradeable, EIP712Upgradeable {
    struct Schema {
        bool active;
        string uri;
        uint64 addedAt;
    }

    struct Entry {
        address issuer;
        address submitter;
        bytes32 receiptHash;
        bytes32 schemaId;
        uint8 outcome;
        uint64 issuedAt;
        uint64 submittedAt;
        uint64 version;
        bytes metadata;
    }

    uint256 public upgradeDelay;
    address public proposedImplementation;
    uint256 public upgradeEffectiveAt;
    mapping(bytes32 => Schema) public schemas;
    mapping(address => Entry[]) public entries;
    mapping(address => mapping(bytes32 => bool)) public usedNonce;
    mapping(address => mapping(address => mapping(bytes32 => bool))) public hasReceipt;
    mapping(address => string) public issuerLabel;
    // ---- new fields consuming the V1 gap (50 -> 48) ----
    uint256 public newField;
    mapping(address => uint256) public newMap;
    uint256[48] private __gap;

    constructor() {
        _disableInitializers();
    }

    function entryCount(address a) external view returns (uint256) {
        return entries[a].length;
    }

    function setNew(uint256 f, address who, uint256 v) external {
        newField = f;
        newMap[who] = v;
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}
}
