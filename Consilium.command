#!/bin/zsh -l
# Double-click in Finder to start Consilium. A login shell picks up nvm and ~/.local/bin.
cd "$(dirname "$0")" || exit 1
[ -s "$HOME/.nvm/nvm.sh" ] && source "$HOME/.nvm/nvm.sh" >/dev/null
export PATH="$HOME/.local/bin:$PATH"
exec node scripts/start.mjs "$@"
