#!/bin/bash
# SHEIN 商品流量 - Mac 安装脚本
# curl -fsSL https://raw.githubusercontent.com/Tiny-cyber/shein-traffic/main/install.sh | bash
set -e

REPO="Tiny-cyber/shein-traffic"
INSTALL_DIR="$HOME/Projects/shein-traffic"

echo "=============================="
echo "  SHEIN 商品流量 - 安装"
echo "=============================="
echo ""

# 1. Node.js
if command -v node &>/dev/null; then
  echo "✓ Node.js: $(node -v)"
elif [ -d "$HOME/.nvm" ]; then
  export NVM_DIR="$HOME/.nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
  if command -v node &>/dev/null; then
    echo "✓ Node.js $(node -v) (via nvm)"
  else
    echo "nvm 已安装但没有 Node，正在安装..."
    nvm install --lts
  fi
else
  echo "未检测到 Node.js，正在通过 nvm 安装..."
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
  export NVM_DIR="$HOME/.nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
  nvm install --lts
  echo "✓ Node.js $(node -v) 安装完成"
fi

NODE_BIN=$(dirname "$(which node)")

# 2. Chrome
if [ -f "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  echo "✓ Chrome 已安装"
else
  echo "✗ 请先安装 Chrome: https://www.google.com/chrome/"
  exit 1
fi

# 3. 代码
if [ -d "$INSTALL_DIR/.git" ]; then
  echo "✓ 项目已存在，更新中..."
  cd "$INSTALL_DIR"
  git pull
else
  if [ -d "$INSTALL_DIR" ]; then
    echo "检测到旧版本（非 git），清理后重新下载..."
    rm -rf "$INSTALL_DIR"
  fi
  echo "下载项目..."
  mkdir -p "$HOME/Projects"
  git clone "https://github.com/$REPO.git" "$INSTALL_DIR"
  cd "$INSTALL_DIR"
fi

# 4. 依赖
echo "安装依赖..."
npm install --silent
echo "✓ 依赖安装完成"

# 5. Chrome 调试模式
PROFILE_DIR="$HOME/.chrome-debug-profile"
PLIST_FILE="$HOME/Library/LaunchAgents/com.chrome-debug.plist"

if [ ! -f "$PLIST_FILE" ]; then
  echo "配置 Chrome 调试模式..."
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST_FILE" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.chrome-debug</string>
    <key>ProgramArguments</key>
    <array>
        <string>/Applications/Google Chrome.app/Contents/MacOS/Google Chrome</string>
        <string>--remote-debugging-port=9222</string>
        <string>--user-data-dir=${PROFILE_DIR}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>StandardOutPath</key>
    <string>/tmp/chrome-debug-stdout.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/chrome-debug-stderr.log</string>
</dict>
</plist>
EOF
  echo "✓ Chrome 调试模式已配置（开机自启）"
fi

if ! curl -s http://127.0.0.1:9222/json/version &>/dev/null; then
  echo "启动调试 Chrome..."
  launchctl load "$PLIST_FILE" 2>/dev/null || true
  sleep 3
fi

# 6. 工作台 + .command
WORK_DIR="$HOME/Desktop/工作台/电商/SHEIN商品流量"
mkdir -p "$WORK_DIR"

COMMAND_FILE="$WORK_DIR/SHEIN商品流量.command"
cat > "$COMMAND_FILE" << SCRIPT
#!/bin/bash
export PATH="${NODE_BIN}:\$PATH"
cd "${INSTALL_DIR}"
git pull --ff-only 2>/dev/null || true
node extract.js
echo ""
echo "按回车关闭窗口..."
read
SCRIPT
chmod +x "$COMMAND_FILE"

# 完成
echo ""
echo "=============================="
echo "  ✓ 安装完成！"
echo "=============================="
echo ""
echo "第一次使用（只做一次）："
echo "  在调试 Chrome 里打开 https://sso.geiwohuo.com 并登录"
echo ""
echo "之后每次使用："
echo "  双击 ~/Desktop/工作台/电商/SHEIN商品流量/SHEIN商品流量.command"
echo "  报告自动保存到同目录下（按月/周归档）"
