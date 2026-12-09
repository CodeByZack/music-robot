# music-robot 快捷入口。直接 `make` 看全部目标。
#
# 交叉编译依赖：zig（brew install zig）+ cargo-zigbuild（cargo install cargo-zigbuild）
# 产物全部落在 deploy/ 下，不入库。

SHELL := /bin/bash
VERSION := $(shell sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)

.PHONY: help dev icons build release package package-linux package-linux-amd64 package-linux-arm64 package-macos package-fpk package-windows check clean

help:
	@echo "music-robot —— 常用命令（VERSION=$(VERSION)）"
	@echo ""
	@echo "开发"
	@echo "  make dev                  后端 + Vite 一起起（Ctrl-C 全停）"
	@echo "  make icons                由 assets/logo.svg 重新生成全站图标"
	@echo "  make build                前端 dist + 本机 debug 二进制"
	@echo "  make release              前端 dist + 本机 release 二进制（target/release/）"
	@echo "  make check                ./harness/init.sh --quick"
	@echo ""
	@echo "打包（产物进 deploy/<target>/，每个目录带 tar.gz + SHA256SUMS）"
	@echo "  make package              全平台：Linux 双架构 + macOS 通用（3 个产物）"
	@echo "  make package-linux        Linux 双架构（amd64 + arm64）"
	@echo "  make package-linux-amd64  Linux x86_64"
	@echo "  make package-linux-arm64  Linux aarch64"
	@echo "  make package-macos        macOS 通用二进制（arm64 + x86_64）"
	@echo "  make package-fpk          飞牛 fnOS 的 .fpk（需 fnpack 在 PATH；ARCH=arm|x86）"
	@echo "  make package-windows      暂不支持（会打印原因并失败）"
	@echo ""
	@echo "  make clean                删 deploy/ 产物（保留 deploy/README.md）"

dev:
	@PORT="$${PORT:-8080}" ./scripts/dev.sh

icons:
	@./scripts/icons.sh

build:
	pnpm -C apps/web build
	cargo build

release:
	pnpm -C apps/web build
	cargo build --release
	@printf "产物：target/release/music-robot（%s）\n" "$$(du -h target/release/music-robot | cut -f1)"

package:
	@VERSION="$(VERSION)" ./scripts/package.sh all

package-linux:
	@VERSION="$(VERSION)" ./scripts/package.sh linux

package-linux-amd64:
	@VERSION="$(VERSION)" ./scripts/package.sh linux-amd64

package-linux-arm64:
	@VERSION="$(VERSION)" ./scripts/package.sh linux-arm64

package-macos:
	@VERSION="$(VERSION)" ./scripts/package.sh macos

package-fpk:
	@./deploy/fpk/build-fpk.sh

package-windows:
	@echo "Windows 暂不支持：代码里有 139 处 Unix 专属调用（sandbox / watcher / 权限），"
	@echo "交叉编译会报 28 个错误。移植清单见 harness/feature_list.json 的 feat-017。"
	@exit 1

check:
	./harness/init.sh --quick

clean:
	@cd "$(CURDIR)" && rm -rf deploy/linux-amd64 deploy/linux-arm64 deploy/darwin-* && rm -f deploy/music-robot-*.tar.gz
	@rm -rf deploy/fpk/dist deploy/fpk/.build
	@echo "已清理 deploy/ 产物（deploy/README.md 与 deploy/fpk/ 源码保留）"
