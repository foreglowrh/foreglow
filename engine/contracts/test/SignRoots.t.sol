// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.28;

import {SignRoots} from "../SignRoots.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes calldata) external;
}

// Run: forge test --root contracts
contract SignRootsTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    SignRoots c;

    // Sign 2352 in anchor 7 and its path, as served at https://foreglow.cloud/v1/anchors/7
    bytes constant TEXT = "FOREGLOW-SIGN1\nid=2352\nkind=lock\nat=2026-11-14T22:08:15.000Z\ntoken_key=\nticker=RAETO\nref=tx 0xa61a9202\nsource_url=https://hoodlock.tech/proof/lock/787\nnote=HoodLock lock #787: 10,000,000 RAETO (0x72be\xe2\x80\xa6533c) locked until 2027-11-14 UTC";
    bytes32 constant ROOT = 0x5dd732e9a3fc6b2c6e1d6cc8128d2109c94b2ca00a0672d5373262382e3c7875;
    bytes32 constant OTHER = 0xfc9bc683394a49a80f13a071cd2272abb1108694e33640145ef2dffb15afba16;

    function setUp() public {
        c = new SignRoots();
        store(33, ROOT);
    }

    function store(uint256 id, bytes32 r) internal {
        (uint256[] memory i, bytes32[] memory h) = one(id, r);
        c.store(i, h);
    }

    function one(uint256 id, bytes32 r) internal pure returns (uint256[] memory i, bytes32[] memory h) {
        i = new uint256[](1);
        h = new bytes32[](1);
        (i[0], h[0]) = (id, r);
    }

    function proof() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](8);
        p[0] = 0xfc9bc683394a49a80f13a071cd2272abb1108694e33640145ef2dffb15afba16;
        p[1] = 0x8d659db59edc5cbddb9c3ec3e22e30a0936ab0cce7c4beea5a64f6e2fdb5071e;
        p[2] = 0x9035f3c856ac704900becd549878803531c664adfd489dc3de46ac1b191bf770;
        p[3] = 0x989cc0c5a2fb7bee5c1870fc90a69ee37405b6c25df13b5e15565754f390a940;
        p[4] = 0x55453e257132b0e53fc5afbb2fade3021f121aefdfdd7b3cad8028df9733f6c5;
        p[5] = 0xe834eded114df466ac957a6b1ccb862f06a766a19bed982f8eb8f3b0fcc6f184;
        p[6] = 0x1c8b46a6a3db24663acd44b5313c4753ee5223c89bb71b95ea554017d20c3742;
        p[7] = 0x63476077e0685d944061c66ec1a9983f0cccee96a9e3166cc39de5288d2101b0;
    }

    function pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? sha256(abi.encodePacked(a, b)) : sha256(abi.encodePacked(b, a));
    }

    function test_realSignIsTrue() public view {
        require(c.verify(33, TEXT, proof()));
    }

    function test_wrongAnchorOrProofIsFalse() public view {
        require(!c.verify(34, TEXT, proof()));
        require(!c.verify(33, TEXT, new bytes32[](0)));
        bytes32[] memory p = proof();
        (p[0], p[1]) = (p[1], p[0]);
        require(!c.verify(33, TEXT, p));
    }

    function testFuzz_anyChangedByteIsFalse(uint256 at, uint8 by) public view {
        bytes memory t = TEXT;
        at %= t.length;
        if (by == 0) by = 1;
        t[at] = bytes1(uint8(t[at]) ^ by);
        require(!c.verify(33, t, proof()));
    }

    function test_singleSignAnchor() public {
        store(40, sha256(TEXT));
        require(c.verify(40, TEXT, new bytes32[](0)));
    }

    // The hash of a tree's inner node is sha256 of 64 bytes; passing those bytes as a sign must fail.
    function test_innerNodeIsNotASign() public {
        bytes32 a = bytes32(abi.encodePacked("FOREGLOW-SIGN1\nid=9\n", bytes12(0)));
        bytes32 b = bytes32(type(uint256).max);
        store(41, pair(a, b));
        require(!c.verify(41, abi.encodePacked(a, b), new bytes32[](0)));
    }

    // Why the contract keeps its own roots: a visitor can submit sha256(made-up sign) as a seal commit. Against the
    // root that mixes seals and signs the made-up sign passes; against the root over signs alone it does not.
    function test_madeUpSignSubmittedAsSeal() public {
        bytes memory made = "FOREGLOW-SIGN1\nid=999999\nkind=listing\nat=2026-12-20T00:00:00Z\ntoken_key=hoodeth:fake\nticker=FAKE\n";
        bytes32 real = sha256(TEXT);
        bytes32[] memory p = new bytes32[](1);
        p[0] = real;
        store(50, pair(sha256(made), real));
        require(c.verify(50, made, p), "a mixed root is unsafe");
        store(51, real);
        require(!c.verify(51, made, p) && !c.verify(51, made, new bytes32[](0)));
        require(c.verify(51, TEXT, new bytes32[](0)));
    }

    function test_onlySignerStores() public {
        (uint256[] memory i, bytes32[] memory h) = one(60, ROOT);
        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(SignRoots.NotSigner.selector));
        c.store(i, h);
        require(c.signsRoot(60) == 0 && c.signer() == address(this));
    }

    function test_rootNeverChanges() public {
        (uint256[] memory i, bytes32[] memory h) = one(33, OTHER);
        vm.expectRevert(abi.encodeWithSelector(SignRoots.AlreadyStored.selector, 33));
        c.store(i, h);
        require(c.signsRoot(33) == ROOT);
    }

    function test_badInputReverts() public {
        (uint256[] memory i, bytes32[] memory h) = one(61, 0);
        vm.expectRevert(abi.encodeWithSelector(SignRoots.BadInput.selector));
        c.store(i, h);
        vm.expectRevert(abi.encodeWithSelector(SignRoots.BadInput.selector));
        c.store(i, new bytes32[](2));
        vm.expectRevert(abi.encodeWithSelector(SignRoots.BadInput.selector));
        c.store(new uint256[](0), new bytes32[](0));
    }

    // The prefix is what separates a sign from every other text the tree could hold.
    function test_otherPrefixIsFalse() public {
        bytes memory t = bytes.concat("PUBLIC-SIGN1\n", new bytes(80));
        store(70, sha256(t));
        require(!c.verify(70, t, new bytes32[](0)));
    }

    function test_batchStoresAllOrNothing() public {
        uint256[] memory i = new uint256[](2);
        bytes32[] memory h = new bytes32[](2);
        (i[0], h[0], i[1], h[1]) = (80, ROOT, 33, ROOT);
        vm.expectRevert(abi.encodeWithSelector(SignRoots.AlreadyStored.selector, 33));
        c.store(i, h);
        require(c.signsRoot(80) == 0);
        (i[1], h[1]) = (80, ROOT);
        vm.expectRevert(abi.encodeWithSelector(SignRoots.AlreadyStored.selector, 80));
        c.store(i, h);
    }

    function testFuzz_strangerNeverStores(address who, uint256 id, bytes32 r) public {
        if (who == address(this)) return;
        (uint256[] memory i, bytes32[] memory h) = one(id, r);
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(SignRoots.NotSigner.selector));
        c.store(i, h);
    }

    function testFuzz_randomProofIsFalse(bytes32[] calldata p) public view {
        if (p.length == 8 && p[0] == OTHER) return;
        require(!c.verify(33, TEXT, p));
    }
}
