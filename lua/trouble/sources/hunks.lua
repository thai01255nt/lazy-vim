-- Trouble source: git hunks of the current file (see lua/hunks.lua).
local Item = require("trouble.item")

---@class trouble.Source.hunks: trouble.Source
local M = {}

M.highlights = { Added = "Added", Removed = "Removed", More = "Comment", Line = "LineNr" }

M.config = {
  modes = {
    hunks = {
      desc = "Git hunks of the current file",
      source = "hunks",
      events = {
        "BufEnter",
        "BufWritePost",
        -- gitsigns sends it after an edit and after a (un)stage
        { event = "User", pattern = "GitSignsUpdate" },
      },
      groups = { { "state", format = "{state:Title} {count}" } },
      sort = { "order", "pos" },
      format = "{kind_icon}{title} {more} {lnum} {added} {removed}",
      focus = true,
      warn_no_results = false,
      open_no_results = true,
      throttle = { refresh = { ms = 150, debounce = true } },
      formatters = {
        more = function(ctx)
          return ctx.item.more > 0 and { text = "+" .. ctx.item.more .. " more", hl = "TroubleHunksMore" } or nil
        end,
        lnum = function(ctx)
          return { text = ":" .. ctx.item.lnum, hl = "TroubleHunksLine" }
        end,
        added = function(ctx)
          return ctx.item.added > 0 and { text = "+" .. ctx.item.added, hl = "TroubleHunksAdded" } or nil
        end,
        removed = function(ctx)
          return ctx.item.removed > 0 and { text = "-" .. ctx.item.removed, hl = "TroubleHunksRemoved" } or nil
        end,
      },
    },
  },
}

local order = { unstaged = 1, untracked = 1, staged = 2 }

function M.get(cb, ctx)
  local buf = ctx.main.buf
  require("hunks").get(buf, function(hunks)
    local last = math.max(vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_line_count(buf) or 1, 1)
    local items = {}
    for i, h in ipairs(hunks) do
      local lnum = math.min(h.lnum, last)
      items[i] = Item.new({
        source = "hunks",
        buf = buf,
        pos = { lnum, 0 },
        end_pos = { math.min(h.end_lnum, last), 0 },
        order = order[h.state],
        item = vim.tbl_extend("force", h, { lnum = lnum }),
      })
    end
    Item.add_id(items, { "state" })
    cb(items)
  end)
end

--- In the preview, show the removed lines above the hunk and colour the added ones.
function M.preview(item, ctx)
  local ns = require("trouble.view.render").ns
  local virt = vim.tbl_map(function(l)
    return { { l == "" and " " or l, "DiffDelete" } }
  end, item.removed_lines)
  if #virt > 0 then
    -- a pure removal happened after its line, unless it was at the top of the file
    local above = item.added > 0
    vim.api.nvim_buf_set_extmark(ctx.buf, ns, item.pos[1] - 1, 0, { virt_lines = virt, virt_lines_above = above })
  end
  for row = item.pos[1], item.added > 0 and item.end_pos[1] or 0 do
    vim.api.nvim_buf_set_extmark(ctx.buf, ns, row - 1, 0, { line_hl_group = "DiffAdd", priority = 170 })
  end
end

return M
