-- Translate REPL in a bottom Snacks terminal (translate-shell `trans`, Google backend).
-- Text with Vietnamese diacritics goes to English; any other text goes to Vietnamese.
--   <leader>tt (normal)  toggle the REPL window (opens it focused, in terminal mode)
--   <leader>tf (normal)  focus the REPL window in terminal mode (opens it if hidden)
--   <leader>tv (visual)  send the selection to the REPL as one input (cursor stays, like `y`)
-- In the REPL (bash `read -e`, readline line editing):
--   Enter             translate everything typed so far
--   \ then Enter      continue on a new line (the newline is kept, the `\` is dropped)
--   paste             a multi-line paste is one input (readline bracketed paste); Enter translates it.
--                     Limit: a paste that arrives while a translation is still running is not
--                     bracketed (readline is not reading then), so each of its lines is one input.
--   Up / Down         earlier inputs of this REPL
--   Ctrl-C            drop the current input, fresh prompt; while a translation runs: stop it
--   Ctrl-D            on an empty prompt: end the REPL (the next toggle/focus/send starts a new one)
--   Esc / Ctrl-[      terminal normal mode (buffer-local, no double Esc); Ctrl-H/J/K/L go to the
--                     window left/below/above/right (LazyVim snacks terminal keys); Alt-A last tab page
-- Hiding the window keeps the REPL running, so earlier translations stay in its scrollback.
local M = {}

local HEIGHT = 12
local VI_CHARS =
  "ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ"

-- Bash, readline via `read -e`:
-- - `read -d $'\r'` ends the input at Enter (CR) only, so a newline inside a bracketed paste stays
--   in the text (with the default delimiter `read` keeps only the first line).
-- - `stty -icanon -icrnl intr undef` runs before the first output: text sent while a translation
--   runs waits byte for byte (CR stays CR) for the next prompt, not echoed (`stty -echo` around
--   `trans`; readline echoes only if the tty echo is on when it starts).
-- - Ctrl-C: SIGINT does not end `read -e`, so at the prompt Ctrl-C is a plain key bound to a macro
--   that appends a literal ^C and submits; an input ending in ^C is dropped. While `trans` runs,
--   `intr ^C` is back on and Ctrl-C stops it (the INT trap only prints a newline).
local REPL = [=[
trap 'printf "\n"' INT
stty -icanon -icrnl intr undef 2>/dev/null
set -o history
HISTFILE=
bind 'TAB: tab-insert' 2>/dev/null
bind '"\C-c": "\C-e\C-v\C-c\r"' 2>/dev/null
printf '\033[2mEnter: translate · \\ Enter: new line · Ctrl-C: drop · Esc: normal mode\033[0m\n'
while :; do
  text= prompt='tr> '
  while :; do
    if ! IFS= read -r -e -d $'\r' -p "$prompt" line; then # Ctrl-D on an empty line
      [[ -z $text ]] && exit 0
      break
    fi
    if [[ $line == *$'\003' ]]; then # Ctrl-C
      text=
      break
    fi
    if [[ $line == *\\ ]]; then
      text+=${line%\\}$'\n' prompt='..> '
      continue
    fi
    text+=$line
    break
  done
  text=${text//$'\r'/$'\n'} # a pasted line break may arrive as CR
  [[ -z ${text//[[:space:]]/} ]] && continue
  history -s -- "$text"
  if LC_ALL=C.UTF-8 grep -q "[$VI_CHARS]" <<<"$text"; then to=en; else to=vi; fi
  printf '\033[1;36m→ %s\033[0m\n' "$to"
  stty -echo intr ^C 2>/dev/null
  out=$(trans -b -no-ansi ":$to" "$text" </dev/null)
  if [[ -n ${out//[[:space:]]/} ]]; then
    printf '%s\n' "$out"
  else
    printf '\033[33m(no translation: Google is refusing this IP for now, e.g. behind WARP/VPN; try again in a few minutes)\033[0m\n'
  fi
  stty echo intr undef 2>/dev/null
  printf '\n'
done
]=]

local s = { term = nil, ready = false, pending = {} } ---@type {term: snacks.win?, ready: boolean, pending: string[]}

local function job()
  return s.term and s.term:buf_valid() and vim.b[s.term.buf].terminal_job_id or nil
end

local function running()
  local id = job()
  return id ~= nil and vim.fn.jobwait({ id }, 0)[1] == -1
end

local function shown()
  return s.term ~= nil and s.term:valid() and s.term:on_current_tab()
end

-- Keep the newest output visible: a terminal window follows output while its cursor is on the last line.
local function scroll()
  if shown() and vim.api.nvim_get_current_win() ~= s.term.win then
    vim.api.nvim_win_set_cursor(s.term.win, { vim.api.nvim_buf_line_count(s.term.buf), 0 })
  end
end

local function flush()
  s.ready = true
  for _, data in ipairs(s.pending) do
    vim.fn.chansend(job(), data)
  end
  s.pending = {}
end

local function win_keys()
  local ok, term_tabs = pcall(require, "term_tabs")
  local keys = ok and term_tabs.term_keys() or {} -- <A-a> last tab page, as in the Claude Code panel
  keys.term_normal = false -- no double-Esc: Esc / Ctrl-[ leaves terminal mode at once
  keys.term_exit = {
    "<C-[>",
    function()
      return "<C-\\><C-n>"
    end,
    mode = "t",
    expr = true,
    desc = "Exit terminal mode",
  }
  return keys
end

-- Show the REPL window without entering it; start a new REPL if none is running.
local function open()
  if not running() then
    if s.term then
      s.term:close()
    end
    s.ready, s.pending = false, {}
    if vim.fn.executable("trans") == 0 then
      vim.notify("trans not found: sudo apt install translate-shell", vim.log.levels.WARN)
    end
    s.term = Snacks.terminal.open({ "bash", "-c", REPL }, {
      env = { VI_CHARS = VI_CHARS .. vim.fn.toupper(VI_CHARS) },
      win = {
        position = "bottom",
        height = HEIGHT,
        enter = false,
        wo = { winbar = " translate vi ↔ en", winfixheight = true },
        keys = win_keys(),
      },
    })
    -- The first output comes after `stty`: from then on queued text can go.
    local buf = s.term.buf
    vim.api.nvim_buf_attach(buf, false, {
      on_lines = function()
        if s.ready or not (s.term and s.term.buf == buf) then
          return true
        end
        for _, l in ipairs(vim.api.nvim_buf_get_lines(buf, 0, -1, false)) do
          if l ~= "" then
            vim.schedule(flush)
            return true
          end
        end
      end,
    })
    return
  end
  if s.term:win_valid() and not s.term:on_current_tab() then
    s.term:hide()
  end
  s.term:show()
end

function M.focus()
  open()
  s.term:focus()
  vim.cmd.startinsert()
end

function M.toggle()
  if shown() and running() then
    s.term:hide()
  else
    M.focus()
  end
end

function M.send(text)
  text = (text or ""):gsub("\r", "")
  if vim.trim(text) == "" then
    return
  end
  if text:sub(-1) == "\\" then
    text = text .. " " -- a final `\` would mean "continue on a new line" to the REPL
  end
  open()
  -- One bracketed paste then Enter: readline takes the newlines as text, not as Enter.
  local data = "\27[200~" .. text .. "\27[201~\r"
  if s.ready then
    vim.fn.chansend(job(), data)
  else
    table.insert(s.pending, data)
  end
  scroll()
end

function M.send_selection()
  local lines = vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos("."), { type = vim.fn.mode() })
  vim.cmd('normal! "_y') -- leave visual mode as `y` does, without touching any register
  M.send(table.concat(lines, "\n"))
end

vim.keymap.set("x", "<leader>tv", M.send_selection, { desc = "[t]ranslate selection in REPL (vi <-> en)" })
vim.keymap.set("n", "<leader>tt", M.toggle, { desc = "[t]ranslate REPL [t]oggle (vi <-> en)" })
vim.keymap.set("n", "<leader>tf", M.focus, { desc = "[t]ranslate REPL [f]ocus (vi <-> en)" })

return M
