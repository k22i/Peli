#!/usr/bin/env python3
"""#92: checks a Windows libmpv-2.dll on any host, from its PE headers.

It must import only DLLs that every Windows 10 PC has, delay-loaded ones
included (no vulkan-1.dll: ADR-0003, and no toolchain runtime), and export
the client API. Prints the imports and the size.
"""

import struct
import sys

SYSTEM = set("""
advapi32 avrt bcrypt cfgmgr32 comdlg32 crypt32 d3d11 d3d9 dwmapi dwrite dxgi
dxva2 gdi32 imm32 iphlpapi kernel32 ncrypt ntdll ole32 oleaut32 propsys rpcrt4
secur32 setupapi shcore shell32 shlwapi ucrtbase user32 userenv usp10 uxtheme
version winmm ws2_32
""".split())


def read(data):
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe : pe + 4] != b"PE\0\0":
        sys.exit("pe_check: not a PE file")
    machine, nsections = struct.unpack_from("<HH", data, pe + 4)
    opt_size = struct.unpack_from("<H", data, pe + 20)[0]
    opt = pe + 24
    if machine != 0x8664 or struct.unpack_from("<H", data, opt)[0] != 0x20B:
        sys.exit("pe_check: not an x86_64 DLL")
    sections = [
        struct.unpack_from("<IIII", data, opt + opt_size + 40 * i + 8)
        for i in range(nsections)
    ]

    def off(rva):
        for vsize, vaddr, rsize, raw in sections:
            if vaddr <= rva < vaddr + max(vsize, rsize):
                return raw + rva - vaddr
        sys.exit(f"pe_check: RVA {rva:#x} is in no section")

    def cstr(rva):
        start = off(rva)
        return data[start : data.index(b"\0", start)].decode("ascii")

    def directory(i):
        return struct.unpack_from("<I", data, opt + 112 + 8 * i)[0]

    imports = []
    # (directory, descriptor size, offset of the DLL name): imports, delay imports.
    for index, size, name_at in ((1, 20, 12), (13, 32, 4)):
        rva = directory(index)
        if not rva:
            continue
        at = off(rva)
        while name := struct.unpack_from("<I", data, at + name_at)[0]:
            imports.append(cstr(name))
            at += size

    exports = set()
    if rva := directory(0):
        at = off(rva)
        count = struct.unpack_from("<I", data, at + 24)[0]
        names = off(struct.unpack_from("<I", data, at + 32)[0])
        exports = {cstr(struct.unpack_from("<I", data, names + 4 * i)[0]) for i in range(count)}
    return sorted(set(imports), key=str.lower), exports


def main():
    with open(sys.argv[1], "rb") as f:
        data = f.read()
    imports, exports = read(data)
    print("imports:", " ".join(imports))
    print(f"size: {len(data)} bytes ({len(data) / 1e6:.1f} MB)")
    bad = [
        d
        for d in imports
        if not (d.lower().startswith("api-ms-win-") or d.lower().removesuffix(".dll") in SYSTEM)
    ]
    if bad:
        sys.exit("pe_check: imports DLLs Windows doesn't have: " + " ".join(bad))
    if "mpv_create" not in exports:
        sys.exit("pe_check: mpv_create isn't exported")
    print("ok")


if __name__ == "__main__":
    main()
