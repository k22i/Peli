# #92: the windows-x86_64 target, sourced by build.sh (which sets here, work,
# dl, src, build, prefix, dist, jobs, the shared FFmpeg lists and meson_build).
# Cross-built on macOS or Linux with a pinned llvm-mingw (UCRT) into one
# libmpv-2.dll with everything static inside:
#
#   <work>/libmpv-windows-x86_64/    bin/libmpv-2.dll, lib/libmpv.dll.a,
#                                    lib/pkgconfig/mpv.pc, include/mpv,
#                                    BUILD-INFO.txt, licences/
#
# Needs: meson ≥ 1.3, ninja, cmake (the three are installed into <work>/venv
# when any is missing), nasm, curl, pkg-config, python3, make and a tar that
# reads zstd.

triple=x86_64-w64-mingw32
# Windows 10: what Go and WebView2 need anyway.
winnt=0x0A00

if ! command -v meson >/dev/null || ! command -v ninja >/dev/null || ! command -v cmake >/dev/null; then
	[ -x "$work/venv/bin/cmake" ] || {
		python3 -m venv "$work/venv"
		"$work/venv/bin/pip" install --quiet meson ninja cmake
	}
	export PATH="$work/venv/bin:$PATH"
fi

case $(uname -s) in
Darwin) tc=$(srcdir llvm-mingw-macos) ;;
Linux) tc=$(srcdir llvm-mingw-linux) ;;
*) echo "build.sh: windows-x86_64 cross-builds on macOS or Linux only" >&2; exit 2 ;;
esac
bin=$tc/bin/$triple

# A new toolchain rebuilds everything (both hosts' are the same release).
toolchain="llvm-mingw $(version_of llvm-mingw-macos)"
[ "$(cat "$build/toolchain" 2>/dev/null)" = "$toolchain" ] || rm -f "$build"/*.done
echo "$toolchain" > "$build/toolchain"

cross=$work/$target/meson-cross.ini
cat > "$cross" <<INI
[binaries]
c = '$bin-clang'
cpp = '$bin-clang++'
ar = '$bin-ar'
ranlib = '$bin-ranlib'
nm = '$bin-nm'
strip = '$bin-strip'
windres = '$bin-windres'
dlltool = '$bin-dlltool'
pkg-config = ['pkg-config', '--static']
nasm = 'nasm'

[built-in options]
c_args = ['-D_WIN32_WINNT=$winnt', '-I$prefix/include']
cpp_args = ['-D_WIN32_WINNT=$winnt', '-I$prefix/include']
# -static: libc++ and libunwind go inside, so the DLL needs no runtime beside it.
# -liconv: meson only looks for iconv where no library has to be named.
c_link_args = ['-static', '-L$prefix/lib', '-liconv']
cpp_link_args = ['-static', '-L$prefix/lib', '-liconv']

[properties]
needs_exe_wrapper = true

[host_machine]
system = 'windows'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'
INI

cmake_cross=$work/$target/cmake-toolchain.cmake
cat > "$cmake_cross" <<CMAKE
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR x86_64)
set(CMAKE_C_COMPILER $bin-clang)
set(CMAKE_CXX_COMPILER $bin-clang++)
set(CMAKE_AR $bin-ar CACHE FILEPATH "")
set(CMAKE_RANLIB $bin-ranlib CACHE FILEPATH "")
set(CMAKE_RC_COMPILER $bin-windres)
set(CMAKE_FIND_ROOT_PATH $prefix)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_C_FLAGS_INIT -D_WIN32_WINNT=$winnt)
set(CMAKE_CXX_FLAGS_INIT -D_WIN32_WINNT=$winnt)
CMAKE

# fresh <name> <stamp>: false when <name> is already built as <stamp> says.
# Otherwise leaves an empty build/<name> to work in; done_with records it.
fresh() {
	[ "$(cat "$build/$1.done" 2>/dev/null)" != "$2" ] || return 1
	echo "--- $1"
	rm -rf "${build:?}/$1" "$build/$1.done"
	mkdir -p "$build/$1"
}
done_with() { echo "$2" > "$build/$1.done"; }
# logged <name> <command…>: run it into <name>.log, showing the end on failure.
logged() {
	local log=$build/$1.log
	shift
	"$@" >> "$log" 2>&1 || { tail -60 "$log"; echo "build.sh: see $log" >&2; exit 1; }
}
# pc <name> <version> <libs> <includedir>: a pkg-config file for a library
# whose own build installs none that works static.
pc() {
	printf 'Name: %s\nDescription: %s\nVersion: %s\nLibs: -L%s %s\nCflags: -I%s\n' \
		"$1" "$1" "$2" "$prefix/lib" "$3" "$4" > "$prefix/lib/pkgconfig/$1.pc"
}

# --- zlib, iconv, C++/WinRT: what macOS has and Windows doesn't -------------

stamp="$(version_of zlib)"
if fresh zlib "$stamp"; then
	: > "$build/zlib.log"
	cp -R "$(srcdir zlib)/." "$build/zlib/"
	logged zlib make -C "$build/zlib" -f win32/Makefile.gcc -j"$jobs" \
		CC="$bin-clang" AR="$bin-ar" RANLIB="$bin-ranlib" RC="$bin-windres" libz.a
	mkdir -p "$prefix/include"
	cp "$build/zlib/zlib.h" "$build/zlib/zconf.h" "$prefix/include/"
	cp "$build/zlib/libz.a" "$prefix/lib/"
	pc zlib "$(version_of zlib)" -lz "$prefix/include"
	done_with zlib "$stamp"
fi

# Subtitles in another character set (UTF-16, --sub-codepage) need iconv.
stamp="$(version_of win-iconv)"
if fresh win-iconv "$stamp"; then
	: > "$build/win-iconv.log"
	dir=$(srcdir win-iconv)
	logged win-iconv "$bin-clang" -O2 -c "$dir/win_iconv.c" -o "$build/win-iconv/win_iconv.o"
	mkdir -p "$prefix/include"
	logged win-iconv "$bin-ar" rcs "$prefix/lib/libiconv.a" "$build/win-iconv/win_iconv.o"
	cp "$dir/iconv.h" "$prefix/include/"
	done_with win-iconv "$stamp"
fi

# Headers only (MSYS2's generated C++/WinRT projection).
stamp="$(version_of cppwinrt)"
if fresh cppwinrt "$stamp"; then
	mkdir -p "$prefix/include"
	rm -rf "$prefix/include/winrt"
	cp -R "$(srcdir cppwinrt)/include/winrt" "$prefix/include/"
	done_with cppwinrt "$stamp"
fi

# --- the same libraries as macOS --------------------------------------------

meson_build fribidi -Ddocs=false -Dbin=false -Dtests=false
meson_build freetype -Derror_strings=false
meson_build harfbuzz -Dfreetype=enabled -Dtests=disabled -Ddocs=disabled -Dutilities=disabled
meson_build libass -Ddirectwrite=enabled -Dasm=enabled -Drequire-system-font-provider=true
meson_build dav1d -Denable_tools=false -Denable_tests=false -Denable_examples=false -Denable_asm=true

# --- shader compilers: D3D11 needs GLSL → SPIR-V → HLSL ----------------------

cmake_flags=(-G Ninja -DCMAKE_TOOLCHAIN_FILE="$cmake_cross" -DCMAKE_BUILD_TYPE=Release
	-DCMAKE_INSTALL_PREFIX="$prefix" -DBUILD_SHARED_LIBS=OFF)

spirv_cross_flags=(-DSPIRV_CROSS_STATIC=ON -DSPIRV_CROSS_SHARED=OFF -DSPIRV_CROSS_CLI=OFF
	-DSPIRV_CROSS_ENABLE_TESTS=OFF -DSPIRV_CROSS_ENABLE_MSL=OFF -DSPIRV_CROSS_ENABLE_CPP=OFF
	-DSPIRV_CROSS_ENABLE_REFLECT=OFF)
stamp="$(version_of spirv-cross) ${spirv_cross_flags[*]}"
if fresh spirv-cross "$stamp"; then
	: > "$build/spirv-cross.log"
	dir=$(srcdir spirv-cross)
	logged spirv-cross cmake -S "$dir" -B "$build/spirv-cross" "${cmake_flags[@]}" "${spirv_cross_flags[@]}"
	logged spirv-cross cmake --build "$build/spirv-cross" -j "$jobs"
	logged spirv-cross cmake --install "$build/spirv-cross"
	abi=$(awk '/define SPVC_C_API_VERSION_(MAJOR|MINOR|PATCH) / { v = v sep $3; sep = "." } END { print v }' "$dir/spirv_cross_c.h")
	# The name mpv and libplacebo ask for, though ours is static.
	pc spirv-cross-c-shared "$abi" "-lspirv-cross-c -lspirv-cross-hlsl -lspirv-cross-glsl -lspirv-cross-core -lc++" "$prefix/include/spirv_cross"
	done_with spirv-cross "$stamp"
fi

shaderc_flags=(-DSHADERC_SKIP_TESTS=ON -DSHADERC_SKIP_EXAMPLES=ON -DSHADERC_SKIP_COPYRIGHT_CHECK=ON
	-DSPIRV_SKIP_EXECUTABLES=ON -DSPIRV_SKIP_TESTS=ON -DENABLE_GLSLANG_BINARIES=OFF -DSPIRV_WERROR=OFF)
stamp="$(version_of shaderc) $(version_of glslang) $(version_of spirv-tools) $(version_of spirv-headers) ${shaderc_flags[*]}"
if fresh shaderc "$stamp"; then
	: > "$build/shaderc.log"
	dir=$(srcdir shaderc)
	logged shaderc cmake -S "$dir" -B "$build/shaderc" "${cmake_flags[@]}" "${shaderc_flags[@]}" \
		-DSHADERC_GLSLANG_DIR="$(srcdir glslang)" \
		-DSHADERC_SPIRV_TOOLS_DIR="$(srcdir spirv-tools)" \
		-DSHADERC_SPIRV_HEADERS_DIR="$(srcdir spirv-headers)"
	# One archive with glslang and SPIRV-Tools inside.
	logged shaderc cmake --build "$build/shaderc" -j "$jobs" --target shaderc_combined
	mkdir -p "$prefix/include"
	cp -R "$dir/libshaderc/include/shaderc" "$prefix/include/"
	cp "$build/shaderc/libshaderc/libshaderc_combined.a" "$prefix/lib/"
	pc shaderc "$(version_of shaderc)" "-lshaderc_combined -lc++" "$prefix/include"
	done_with shaderc "$stamp"
fi

meson_build libplacebo -Dd3d11=enabled -Dshaderc=enabled -Ddemos=false -Dtests=false

# --- FFmpeg -----------------------------------------------------------------

ffmpeg_flags=(
	--prefix="$prefix"
	--enable-cross-compile --target-os=mingw32 --arch=x86_64 --cross-prefix="$bin-"
	--cc="$bin-clang" --cxx="$bin-clang++"
	--extra-cflags="-D_WIN32_WINNT=$winnt -I$prefix/include" --extra-ldflags="-static -L$prefix/lib"
	--pkg-config=pkg-config --pkg-config-flags=--static
	--enable-static --disable-shared
	--disable-programs --disable-doc --disable-debug --disable-avdevice
	--disable-encoders --disable-muxers --disable-devices --disable-outdevs --disable-indevs
	--disable-filters --enable-filter="$ffmpeg_filters"
	--disable-protocols --enable-protocol="$ffmpeg_protocols"
	# Nothing found by accident: only what is named here. TLS is Windows' own.
	--disable-autodetect
	--enable-w32threads --enable-d3d11va --enable-dxva2 --enable-schannel --enable-zlib --enable-iconv
	--enable-libdav1d
)
ffmpeg_dir=$(srcdir ffmpeg)
ffmpeg_stamp="$(version_of ffmpeg) ${ffmpeg_flags[*]}"
if fresh ffmpeg "$ffmpeg_stamp"; then
	(
		cd "$build/ffmpeg"
		"$ffmpeg_dir/configure" "${ffmpeg_flags[@]}" > "$build/ffmpeg.log" 2>&1 || { tail -50 ffbuild/config.log; exit 1; }
		logged ffmpeg make -j"$jobs"
		logged ffmpeg make install
	)
	done_with ffmpeg "$ffmpeg_stamp"
fi
check_lgpl

# --- mpv --------------------------------------------------------------------

# The libmpv client only, drawing into its own child window (wid, ADR-0002)
# through D3D11: no OpenGL, no Vulkan (so no vulkan-1.dll), no Lua and so on.
mpv_flags=(
	-Dgpl=false -Dlibmpv=true -Dcplayer=false -Dtests=false -Dfuzzers=false -Dbuild-date=false
	-Ddefault_library=shared -Dprefer_static=true -Dcpp_std=c++20
	-Diconv=enabled -Dzlib=enabled -Dvector=enabled
	-Dd3d11=enabled -Dshaderc=enabled -Dspirv-cross=enabled -Dd3d-hwaccel=enabled -Dd3d9-hwaccel=enabled
	-Dwasapi=enabled -Dwin32-smtc=enabled -Dgl=disabled -Dwin32-threads=enabled
)
mpv_dir=$(srcdir mpv)
echo "--- mpv"
rm -rf "$build/mpv"
: > "$build/mpv.log"
logged mpv meson setup "$build/mpv" "$mpv_dir" --cross-file "$cross" --prefix "$prefix" --libdir lib \
	--buildtype release -Db_ndebug=true -Dauto_features=disabled -Dwrap_mode=nodownload "${mpv_flags[@]}"
logged mpv meson install -C "$build/mpv"

# --- package ----------------------------------------------------------------

mkdir -p "$dist/bin" "$dist/lib/pkgconfig" "$dist/include" "$dist/licences"
cp -R "$prefix/include/mpv" "$dist/include/"
cp "$prefix/bin/libmpv-2.dll" "$dist/bin/"
cp "$prefix/lib/libmpv.dll.a" "$dist/lib/"
"$bin-strip" -s "$dist/bin/libmpv-2.dll"

mpv_version=$(sed -n 's/^Version: //p' "$prefix/lib/pkgconfig/mpv.pc")
cat > "$dist/lib/pkgconfig/mpv.pc" <<PC
prefix=\${pcfiledir}/../..
libdir=\${prefix}/lib
includedir=\${prefix}/include

Name: mpv
Description: mpv media player client library (Peli's LGPL build, #92)
Version: $mpv_version
Libs: -L\${libdir} -lmpv
Cflags: -I\${includedir}
PC

# Only Windows' own DLLs: a PC must not need anything beside the exe.
"$here/smoke.sh" "$dist"

copy_licences \
	"zlib LICENSE" \
	"win-iconv readme.txt" \
	"shaderc LICENSE" \
	"glslang LICENSE.txt" \
	"spirv-tools LICENSE" \
	"spirv-headers LICENSE" \
	"spirv-cross LICENSE" \
	"cppwinrt share/licenses/cppwinrt/LICENSE"
# The C and C++ runtimes linked in from the toolchain.
mkdir -p "$dist/licences/llvm-mingw"
cp "$tc/LICENSE.TXT" "$dist/licences/llvm-mingw/"
cp "$tc/$triple/share/mingw32/COPYING.MinGW-w64-runtime.txt" "$tc/$triple/share/mingw32/COPYING.winpthreads.txt" "$dist/licences/llvm-mingw/"

check_mpv_lgpl
unpacked=$(du -sk "$dist/bin/libmpv-2.dll" | cut -f1)
{
	echo "Peli libmpv $target (#92, ADR-0003)"
	echo
	echo "Sources:"
	awk '!/^#/ && NF { printf "  %-16s %-12s %s %s\n", $1, $2, $3, $4 }' "$here/sources.txt"
	echo
	echo "Licence: LGPL 3 or later as a whole, because of shaderc (Apache 2.0). mpv (-Dgpl=false) and FFmpeg (without its GPL, version 3 or non-free options) are LGPL 2.1 or later."
	echo "Minimum Windows: 10 (x86_64, UCRT)"
	echo "Compiler: $("$bin-clang" --version | head -1) ($toolchain)"
	echo "Size: libmpv-2.dll $unpacked KiB unpacked"
	echo
	echo "mpv features: $mpv_features"
	echo "mpv meson options: ${mpv_flags[*]}"
	echo
	ffmpeg_config=$(sed -n 's/^#define FFMPEG_CONFIGURATION "\(.*\)"$/\1/p' "$build/ffmpeg/config.h")
	echo "FFmpeg configure: ${ffmpeg_config//$work/<work>}"
} > "$dist/BUILD-INFO.txt"

publish_tarball
echo "built $dist (libmpv-2.dll $unpacked KiB, tar.xz $(du -sk "$dist.tar.xz" | cut -f1) KiB)"
