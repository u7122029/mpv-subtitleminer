local utils = require("mp.utils")
local options = require("mp.options")

-- This script's file as it is now. mpv only reads it at startup, so after an update it no
-- longer matches what's running (see try_start_on_port).
local script_path = debug.getinfo(1, "S").source:match("^@(.*)$")
local function read_script_file()
  local file = script_path and io.open(script_path, "rb")
  local text = file and file:read("*a")
  if file then file:close() end
  return text
end
local loaded_script = read_script_file()

-- Tag on mpv's on-screen messages; gains the version once the binary has been found
-- (see read_binary_version), e.g. "[mpv-subtitleminer v0.4.0]".
local osd_tag = "[mpv-subtitleminer]"
local function osd(message, duration)
  mp.osd_message(osd_tag .. " " .. message, duration)
end

-- Defaults - overridden by script-opts/mpv-subtitleminer.conf
local opts = {
  -- Either adjust settings here OR in script-opts/mpv-subtitleminer.conf
  ports = { 61777, 61778, 61779, 61780, 61781 },
  auto_start = true,
  mine_key = "Ctrl+m",
  -- Load a translation track as mpv's secondary subtitle when a file opens,
  -- so the web page receives both languages without switching tracks.
  auto_secondary_sub = true,
  -- Comma-separated language codes/names, matched against each track's
  -- language and title (case-insensitive).
  primary_sub_langs = "ja,jpn,jp,japanese,日本語",
  secondary_sub_langs = "en,eng,english",
  -- Draw the secondary subtitle on screen (toggle while watching with Ctrl+e).
  show_secondary_sub = false,
  -- Open the page in the browser once the server has started (Ctrl+o opens it any time).
  auto_open_page = false,
}

options.read_options(opts, "mpv-subtitleminer")

-- Convert ports from string to table if needed
if type(opts.ports) == "string" then
  local ports_table = {}
  for port_str in opts.ports:gmatch("[^,]+") do
    local port = tonumber(port_str)
    if port and port > 0 and port <= 65535 then
      table.insert(ports_table, port)
    else
      mp.msg.warn("Invalid port value: " .. port_str)
    end
  end
  opts.ports = ports_table
end

if #opts.ports == 0 then
  mp.msg.error("No valid ports configured")
  osd("No valid ports configured", 5)
  return
end

local platform = mp.get_property_native("platform")

-- mpv's config folder ("~~/"): where the binary, ffmpeg and index.html are installed.
local config_folder_path = mp.command_native({ "expand-path", "~~/" })
local binary_name = platform == "windows" and "mpv-subtitleminer.exe" or "mpv-subtitleminer"
local binary_path = utils.join_path(config_folder_path, binary_name)

-- Verify binary exists
local info, err = utils.file_info(binary_path)
if err then
  osd("mpv-subtitleminer binary not found at " .. binary_path, 5)
  mp.msg.error("mpv-subtitleminer binary not found at: " .. binary_path)
  return
else
  mp.msg.info("mpv-subtitleminer binary found at: " .. binary_path)
end

-- The installed server's version ("mpv-subtitleminer 0.4.0" from --version), shown in the
-- on-screen tag. Read again on restart, since the page's Update button replaces the binary.
local function read_binary_version()
  local result = mp.command_native({
    name = "subprocess",
    playback_only = false,
    capture_stdout = true,
    capture_stderr = true,
    args = { binary_path, "--version" },
  })
  local version = result and result.status == 0 and result.stdout
      and result.stdout:match("(%d+%.%d+%.%d+)")
  if version then
    osd_tag = "[mpv-subtitleminer v" .. version .. "]"
    mp.msg.info("mpv-subtitleminer version " .. version)
  else
    mp.msg.warn("Could not read the mpv-subtitleminer version")
  end
end
read_binary_version()

-- Find ffmpeg binary (next to mpv-subtitleminer first, then PATH)
local function find_ffmpeg()
  local ffmpeg_name = platform == "windows" and "ffmpeg.exe" or "ffmpeg"

  -- 1. Check next to mpv-subtitleminer binary
  local local_ffmpeg = utils.join_path(config_folder_path, ffmpeg_name)
  local local_info, local_err = utils.file_info(local_ffmpeg)
  if not local_err then
    mp.msg.info("Found ffmpeg next to binary: " .. local_ffmpeg)
    return local_ffmpeg
  end

  -- 2. Fall back to PATH
  mp.msg.info("Using ffmpeg from PATH")
  return ffmpeg_name
end

-- Check if ffmpeg has https protocol support
local function check_ffmpeg_https(ffmpeg_path)
  local result = mp.command_native({
    name = "subprocess",
    playback_only = false,
    capture_stdout = true,
    capture_stderr = true,
    args = { ffmpeg_path, "-protocols" },
  })

  if result and result.stdout then
    if result.stdout:find("https") then
      mp.msg.info("ffmpeg has HTTPS protocol support")
      return true
    end
  end

  mp.msg.warn("ffmpeg does NOT have HTTPS support - network streams will not work!")
  mp.msg.warn("To enable network support, use an ffmpeg build with openssl/gnutls enabled")
  return false
end

local ffmpeg_path = find_ffmpeg()
local ffmpeg_has_https = check_ffmpeg_https(ffmpeg_path)

local function get_mpv_pid()
  local pid = mp.get_property_native("pid") or mp.get_property_native("process-id")
  if type(pid) == "number" and pid > 0 then
    return pid
  end
  return nil
end

-- The IPC socket the server talks to mpv through. If input-ipc-server is set (mpv.conf
-- or the command line) that one is used; otherwise this instance gets its own, so no
-- mpv.conf change is needed and several mpv windows never share a socket.
local function find_mpv_socket()
  local socket_path = mp.get_property("input-ipc-server") or ""

  if socket_path == "" then
    local suffix = tostring(get_mpv_pid() or math.random(100000, 999999))
    if platform == "windows" then
      socket_path = "\\\\.\\pipe\\mpv-subtitleminer-" .. suffix
    else
      socket_path = "/tmp/mpv-subtitleminer-" .. suffix .. ".sock"
    end
    mp.set_property("input-ipc-server", socket_path)
    if (mp.get_property("input-ipc-server") or "") ~= socket_path then
      mp.msg.error("Could not set input-ipc-server to " .. socket_path)
      return nil
    end
    mp.msg.info("Created IPC socket " .. socket_path)
  end

  if platform == "windows" then
    if not socket_path:match("^\\\\.\\pipe") and not socket_path:match("^//%.%/pipe") then
      socket_path = "\\\\.\\pipe" .. socket_path:gsub("/", "\\")
    else
      socket_path = socket_path:gsub("/", "\\")
    end
  end

  return socket_path
end

local mpv_socket = find_mpv_socket()
if not mpv_socket then
  mp.msg.error("Could not determine mpv IPC socket path")
  osd("Could not set up mpv's IPC socket", 5)
  return
else
  mp.msg.info("Using mpv IPC socket at: " .. mpv_socket)
end

local page_path = utils.join_path(config_folder_path, "index.html")

local server_process = nil
local server_running = false
local current_port = nil
local startup_timer = nil

local page_opened = false
local open_page
local start_server
-- Set by restart_server: start again once the stopped server has exited.
local restart_pending = false
-- Identifies the current launch attempt. The server sends it back over mpv's IPC
-- ("subtitleminer-ready") once it's listening, so a late message from an earlier attempt
-- (e.g. on a port that turned out to be busy) can't mark this one as started.
local launch_token = nil
local launch_count = 0
-- How long to wait for that message before assuming the server started anyway (an older
-- server binary doesn't send it).
local READY_FALLBACK_SECONDS = 15

local function mark_server_ready(port)
  if startup_timer then
    startup_timer:kill()
    startup_timer = nil
  end
  if server_running or not server_process then
    return
  end
  server_running = true
  mp.msg.info("Server confirmed running on port " .. port)
  osd("server started on port " .. port .. "\nCtrl+o opens the page", 3)
  if opts.auto_open_page and not page_opened then
    open_page()
  end
end

mp.register_script_message("subtitleminer-ready", function(token, port)
  if token == nil or token ~= launch_token or tonumber(port) ~= current_port then
    mp.msg.debug("Ignoring a ready message from an earlier launch attempt")
    return
  end
  mark_server_ready(current_port)
end)

local function try_start_on_port(port_index)
  if port_index > #opts.ports then
    mp.msg.error("Failed to start server on any port")
    osd("Failed to start server on any port", 5)
    return
  end

  local port = opts.ports[port_index]
  mp.msg.info("Trying to start server on port " .. port .. "...")
  current_port = port

  launch_count = launch_count + 1
  launch_token = string.format("%d-%d-%d", get_mpv_pid() or 0, launch_count, math.random(1, 1e9))
  local token = launch_token

  local args = { binary_path, mpv_socket, tostring(port), ffmpeg_path, "--page-path", page_path,
    "--ready-token", token }
  -- Lets the page ask for an mpv restart when an update replaced this script.
  local script_file = read_script_file()
  table.insert(args, "--script-state")
  table.insert(args, script_file and script_file ~= loaded_script and "outdated" or "current")
  local mpv_pid = get_mpv_pid()
  if mpv_pid then
    table.insert(args, "--expected-mpv-pid")
    table.insert(args, tostring(mpv_pid))
  else
    mp.msg.warn("Could not determine mpv PID; instance validation disabled")
  end

  server_process = mp.command_native_async({
    name = "subprocess",
    playback_only = false,
    capture_stdout = true,
    capture_stderr = true,
    args = args,
  }, function(success, result, error)
    local was_confirmed_running = server_running
    server_running = false
    server_process = nil

    if startup_timer then
      startup_timer:kill()
      startup_timer = nil
    end

    if restart_pending then
      restart_pending = false
      current_port = nil
      -- A moment for the old process to let go of its port.
      mp.add_timeout(0.3, start_server)
      return
    end

    local stderr_text = result and result.stderr or ""
    local is_port_error = stderr_text:find("Address already in use") or
        stderr_text:find("os error 98") or
        stderr_text:find("os error 10048") -- Windows

    if result then
      if result.stdout and result.stdout ~= "" then
        for line in result.stdout:gmatch("[^\r\n]+") do
          mp.msg.info("" .. line)
        end
      end
      if result.stderr and result.stderr ~= "" then
        for line in result.stderr:gmatch("[^\r\n]+") do
          mp.msg.warn("" .. line)
        end
      end
    end

    if stderr_text:find("MPV_IPC_PID_MISMATCH") then
      mp.msg.error("mpv IPC socket belongs to a different mpv instance (shared input-ipc-server)")
      osd(
        "IPC socket is in use by another mpv instance\nSet a unique input-ipc-server per instance",
        6)
      current_port = nil
      return
    end

    if stderr_text:find("Failed to connect to mpv socket") or stderr_text:find("Failed to connect to mpv pipe") then
      mp.msg.error("Could not connect to mpv IPC socket at: " .. mpv_socket)
      osd("can't connect to mpv IPC socket\n" .. mpv_socket, 6)
      current_port = nil
      return
    end

    if is_port_error then
      mp.msg.info("Port " .. port .. " in use, trying next...")
      try_start_on_port(port_index + 1)
      return
    end

    if was_confirmed_running then
      if not success then
        local error_msg = error or "unknown error"
        mp.msg.error("Server exited with error: " .. error_msg)
        osd("server stopped (error)", 3)
      else
        local status = result and result.status or "unknown"
        mp.msg.info("Server exited with status: " .. tostring(status))
        osd("server stopped", 2)
      end
    elseif not (result and result.killed_by_us) then
      mp.msg.error("Server exited before it was ready on port " .. port)
      osd("server failed to start (see the console)", 4)
    end

    current_port = nil
  end)

  if server_process then
    -- The server reports "subtitleminer-ready" once it's listening (see above). Probing
    -- ffmpeg and connecting to mpv can take seconds, so a process that's merely still
    -- alive isn't ready yet. Only if the message never comes is it assumed started.
    startup_timer = mp.add_timeout(READY_FALLBACK_SECONDS, function()
      startup_timer = nil
      if server_process and launch_token == token and not server_running then
        mp.msg.warn("Server didn't report ready within " .. READY_FALLBACK_SECONDS
          .. "s; assuming it's running on port " .. port)
        mark_server_ready(port)
      end
    end)
  else
    mp.msg.error("Failed to start server process")
    osd("Failed to start server", 3)
  end
end

start_server = function()
  if server_running or server_process then
    osd("Server already running on port " .. (current_port or "unknown"), 2)
    return
  end

  mp.msg.info("Starting mpv-subtitleminer server...")
  osd("Starting server...", 2)

  try_start_on_port(1)
end

local function stop_server()
  if not server_process then
    osd("Server not running", 2)
    return
  end

  mp.msg.info("Stopping mpv-subtitleminer server...")
  osd("Stopping server...", 2)

  local proc = server_process
  server_process = nil
  server_running = false
  mp.abort_async_command(proc)
end

-- Stops the server and starts it again, e.g. after the page installed an update (the server
-- sends this message itself once the new files are in place).
local function restart_server()
  if not server_process then
    start_server()
    return
  end
  mp.msg.info("Restarting mpv-subtitleminer server...")
  read_binary_version()
  restart_pending = true
  stop_server()
end

-- Opens the page the server hosts. Served over http://127.0.0.1 (not opened from disk) so
-- AnkiConnect accepts it without any CORS changes.
open_page = function()
  if not (server_running and current_port) then
    osd("Server not running (Ctrl+a starts it)", 3)
    return
  end
  local url = "http://127.0.0.1:" .. current_port .. "/"
  local args
  if platform == "windows" then
    args = { "cmd", "/c", "start", "", url }
  elseif platform == "darwin" then
    args = { "open", url }
  else
    args = { "xdg-open", url }
  end
  page_opened = true
  mp.msg.info("Opening " .. url)
  osd("Opening " .. url, 2)
  mp.command_native_async({
    name = "subprocess",
    playback_only = false,
    detach = true,
    args = args,
  }, function(success, result)
    if not success or (result and result.status ~= 0 and result.status ~= nil) then
      mp.msg.warn("Could not open the browser; visit " .. url)
      osd("Open " .. url .. " in your browser", 5)
    end
  end)
end

local function toggle_server()
  if server_running or server_process then
    stop_server()
  else
    start_server()
  end
end

-- ── Automatic primary/secondary subtitle selection ──────────────────────────
-- mpv decodes the secondary subtitle track even while it is hidden, and the
-- server streams it to the page's "Secondary" column.

local function split_list(s)
  local list = {}
  for item in tostring(s):gmatch("[^,]+") do
    item = item:gsub("^%s+", ""):gsub("%s+$", "")
    if item ~= "" then
      table.insert(list, item:lower())
    end
  end
  return list
end

local primary_langs = split_list(opts.primary_sub_langs)
local secondary_langs = split_list(opts.secondary_sub_langs)

-- True if the track's language code or title matches one of `langs`.
local function track_matches(track, langs)
  local lang = (track.lang or ""):lower()
  local title = (track.title or ""):lower()
  for _, want in ipairs(langs) do
    if lang == want or lang:sub(1, #want + 1) == want .. "-" then
      return true
    end
    -- Names like "english" may only appear in the title; skip short codes
    -- there so "en" doesn't match any title containing those letters.
    if #want >= 4 and title:find(want, 1, true) then
      return true
    end
  end
  return false
end

-- Lower for forced / "Signs & Songs" tracks, which have no text during dialogue.
local function dialogue_score(track)
  local title = (track.title or ""):lower()
  local score = 0
  if track.forced then score = score - 2 end
  if title:find("sign", 1, true) or title:find("song", 1, true) then score = score - 2 end
  return score
end

-- Best text subtitle track for `langs`, preferring full dialogue tracks.
-- `exclude_id` is skipped.
local function find_sub_track(tracks, langs, exclude_id)
  local best, best_score
  for _, track in ipairs(tracks) do
    if track.type == "sub" and not track.image and track.id ~= exclude_id
        and track_matches(track, langs) then
      local score = dialogue_score(track)
      if not best or score > best_score then
        best, best_score = track, score
      end
    end
  end
  return best
end

local function find_track_by_id(tracks, id)
  for _, track in ipairs(tracks) do
    if track.type == "sub" and track.id == id then
      return track
    end
  end
  return nil
end

local function describe(track)
  return "#" .. track.id .. " " .. (track.title or track.lang or "")
end

-- The secondary track this script selected last, to tell it from one chosen by hand.
local auto_secondary_id
-- The secondary track while the shortcuts show it as the main one (see cycle_sub).
local lent_secondary_id
-- Whether the translation starts hidden is only decided once, so Ctrl+e isn't undone.
local visibility_decided = false

local function decide_visibility()
  if not visibility_decided then
    visibility_decided = true
    mp.set_property_native("secondary-sub-visibility", opts.show_secondary_sub)
  end
end

local function auto_select_subtitles()
  if not opts.auto_secondary_sub then
    return
  end
  local tracks = mp.get_property_native("track-list") or {}

  -- Primary: switch to the study language if a different language is showing.
  local sid = mp.get_property_native("sid")
  local current = type(sid) == "number" and find_track_by_id(tracks, sid) or nil
  if not current or not track_matches(current, primary_langs) then
    local primary = find_sub_track(tracks, primary_langs, nil)
    if primary then
      mp.set_property_native("sid", primary.id)
      sid = primary.id
      mp.msg.info("Primary subtitle: " .. describe(primary))
    end
  end

  -- Secondary: fill it in if nothing is set, or choose again if the current one was chosen
  -- here: the best track may have been the main subtitle until the study language was added.
  -- Tracks chosen by hand and watch-later resumes are kept.
  local secondary_sid = mp.get_property_native("secondary-sid")
  local is_set = type(secondary_sid) == "number"
  if is_set and secondary_sid ~= auto_secondary_id then
    return
  end
  local secondary = find_sub_track(tracks, secondary_langs, sid)
  local main = type(sid) == "number" and find_track_by_id(tracks, sid) or nil
  if secondary and main and track_matches(main, secondary_langs)
      and dialogue_score(secondary) < dialogue_score(main) then
    -- The full translation is the main subtitle; its signs track would look empty.
    secondary = nil
  end
  if not secondary then
    if is_set then
      mp.set_property_native("secondary-sid", false)
    end
    return
  end
  auto_secondary_id = secondary.id
  if secondary.id == secondary_sid then
    return
  end
  mp.set_property_native("secondary-sid", secondary.id)
  decide_visibility()
  mp.msg.info("Secondary subtitle: " .. describe(secondary)
    .. (mp.get_property_native("secondary-sub-visibility") and "" or " (hidden)"))
end

-- Re-check whenever a subtitle track is added after the file opened (e.g. a
-- Japanese .ass dragged onto the window, or loaded with sub-add). Only an
-- increase in the number of subtitle tracks triggers this, so switching tracks
-- by hand is never overridden.
local sub_track_count = 0

local function count_sub_tracks(tracks)
  local n = 0
  for _, track in ipairs(tracks or {}) do
    if track.type == "sub" then n = n + 1 end
  end
  return n
end

mp.register_event("file-loaded", function()
  lent_secondary_id = nil
  sub_track_count = count_sub_tracks(mp.get_property_native("track-list"))
  auto_select_subtitles()
end)

mp.observe_property("track-list", "native", function(_, tracks)
  local n = count_sub_tracks(tracks)
  local added = n > sub_track_count
  sub_track_count = n
  if added and mp.get_property_native("time-pos") ~= nil then
    auto_select_subtitles()
  end
end)

-- ── Choosing subtitle tracks ────────────────────────────────────────────────
-- mpv can't use one track as both the main and the secondary subtitle. Its own shortcuts
-- skip a track in the other slot, or fail, so a hidden secondary makes it look missing.
-- These make every track reachable, and serve the page's track menus.

local SLOTS = {
  primary = { property = "sid", other = "secondary-sid", label = "Subtitles" },
  secondary = { property = "secondary-sid", other = "sid", label = "Secondary subtitles" },
}

local function track_id(property)
  local id = mp.get_property_native(property)
  return type(id) == "number" and id or nil
end

local function sub_tracks()
  local subs = {}
  for _, track in ipairs(mp.get_property_native("track-list") or {}) do
    if track.type == "sub" then table.insert(subs, track) end
  end
  return subs
end

local function show_track(slot, id)
  local track = id and find_track_by_id(sub_tracks(), id)
  local text = slot.label .. ": " .. (track and describe(track) or "none")
  if track and slot == SLOTS.secondary and not mp.get_property_native("secondary-sub-visibility") then
    text = text .. " (hidden)"
  end
  mp.osd_message(text, 2)
end

-- Selects track `id` (nil for none) in a slot. If the other slot has it, they swap.
local function set_sub_track(slot, id)
  if id and not find_track_by_id(sub_tracks(), id) then
    return
  end
  local before = track_id(slot.property)
  if before ~= id then
    local swap = id and track_id(slot.other) == id
    if swap then
      mp.set_property_native(slot.other, false)
    end
    mp.set_property_native(slot.property, id or false)
    if swap and before then
      mp.set_property_native(slot.other, before)
    end
    if track_id("secondary-sid") then
      decide_visibility()
    end
  end
  -- Chosen by hand from now on, so adding a file doesn't replace it.
  auto_secondary_id = nil
  lent_secondary_id = nil
  show_track(slot, id)
end

-- Steps the main subtitle through every track and "none". The secondary track is lent to
-- the main slot when its turn comes, and goes back once the main slot moves on.
local function cycle_sub(step)
  local tracks = sub_tracks()
  if #tracks == 0 then
    mp.osd_message("No subtitle tracks", 2)
    return
  end
  local position = 0
  local sid = track_id("sid")
  for i, track in ipairs(tracks) do
    if track.id == sid then position = i end
  end
  local track = tracks[(position + step) % (#tracks + 1)]
  local id = track and track.id
  local secondary = track_id("secondary-sid")
  if id and id == secondary then
    mp.set_property_native("secondary-sid", false)
    mp.set_property_native("sid", id)
    lent_secondary_id = id
  else
    mp.set_property_native("sid", id or false)
    if lent_secondary_id and not secondary then
      mp.set_property_native("secondary-sid", lent_secondary_id)
    end
    lent_secondary_id = nil
  end
  show_track(SLOTS.primary, id)
end

-- From the page: a slot's name, and a track id or "no".
mp.register_script_message("subtitleminer-set-track", function(name, id)
  if SLOTS[name] then
    set_sub_track(SLOTS[name], tonumber(id))
  end
end)

-- Named differently from mpv's commands but on its default keys. Keys set in input.conf win.
mp.add_key_binding("j", "cycle-sub", function() cycle_sub(1) end, { repeatable = true })
mp.add_key_binding("J", "cycle-sub-down", function() cycle_sub(-1) end, { repeatable = true })

local has_input, input = pcall(require, "mp.input")
local has_menu = has_input and type(input) == "table" and input.select ~= nil

local function open_track_menu(slot)
  local tracks = sub_tracks()
  if #tracks == 0 then
    mp.osd_message("No subtitle tracks", 2)
    return
  end
  local current, other = track_id(slot.property), track_id(slot.other)
  local items, default = { "None" }, 1
  for i, track in ipairs(tracks) do
    local item = "#" .. track.id .. " " .. (track.title or track.lang or "Untitled")
    if track.title and track.lang then item = item .. " (" .. track.lang .. ")" end
    if track.id == other then
      item = item .. (slot == SLOTS.primary and " [secondary now]" or " [main now]")
    end
    items[i + 1] = item
    if track.id == current then default = i + 1 end
  end
  input.select({
    prompt = slot.label .. ":",
    items = items,
    default_item = default,
    submit = function(i)
      set_sub_track(slot, i > 1 and tracks[i - 1].id or nil)
    end,
  })
end

if has_menu then
  mp.add_key_binding("g-s", "select-sub", function() open_track_menu(SLOTS.primary) end)
  mp.add_key_binding("g-S", "select-secondary-sub", function() open_track_menu(SLOTS.secondary) end)
end

-- The subtitle button in mpv's on-screen controls, unless its clicks were customised.
local function set_up_osc_button()
  local own = mp.command_native({ "expand-path", "~~/script-opts/osc.conf" })
  local file = io.open(own, "r")
  local conf = file and file:read("*a") or ""
  if file then file:close() end
  local script_opts = mp.get_property_native("script-opts") or {}
  local function set(button, command)
    local key = "sub_track_mbtn_" .. button .. "_command"
    if not conf:find(key, 1, true) and not script_opts["osc-" .. key] then
      mp.commandv("change-list", "script-opts", "append", "osc-" .. key .. "=" .. command)
    end
  end
  local prefix = "script-binding " .. mp.get_script_name() .. "/"
  set("left", prefix .. "cycle-sub")
  set("mid", prefix .. "cycle-sub-down")
  if has_menu then
    set("right", prefix .. "select-sub; script-message-to osc osc-hide")
  end
end

set_up_osc_button()

-- Anything else that asks for a track the other slot has, such as mpv's right-click menu:
-- mpv refuses and only its error message says which track was wanted.
mp.enable_messages("error")
mp.register_event("log-message", function(event)
  local id = tonumber(event.text:match("^Track (%d+) is already selected"))
  if not id or (mp.get_property("lavfi-complex") or "") ~= "" then
    return
  end
  if track_id("secondary-sid") == id then
    set_sub_track(SLOTS.primary, id)
  elseif track_id("sid") == id then
    set_sub_track(SLOTS.secondary, id)
  end
end)

local function toggle_secondary_visibility()
  if type(mp.get_property_native("secondary-sid")) ~= "number" then
    mp.osd_message("No secondary subtitle loaded", 2)
    return
  end
  local visible = not mp.get_property_native("secondary-sub-visibility")
  mp.set_property_native("secondary-sub-visibility", visible)
  mp.osd_message("Secondary subtitle: " .. (visible and "shown" or "hidden"), 2)
end

mp.add_key_binding("Ctrl+e", "toggle-secondary-sub", toggle_secondary_visibility)

if opts.auto_start then
  mp.add_timeout(1, function()
    start_server()
  end)
end

mp.register_script_message("toggle-subtitleminer", toggle_server)
mp.register_script_message("restart-subtitleminer", restart_server)
mp.add_key_binding("Ctrl+a", "toggle-subtitleminer", toggle_server)
mp.register_script_message("open-subtitleminer-page", function() open_page() end)
mp.add_key_binding("Ctrl+o", "open-subtitleminer-page", function() open_page() end)

if opts.mine_key ~= "" then
  mp.add_key_binding(opts.mine_key, "mine-current-subtitle", function()
    if not server_running then
      osd("Start the server with Ctrl+a", 3)
      return
    end
    local dialogue = mp.get_property("sub-text/ass-full", "")
    if dialogue == "" then
      osd("No primary subtitle on screen", 3)
      return
    end
    osd("Sending to Anki…", 2)
    mp.commandv("script-message", "subtitleminer-mine", mp.get_property("path", ""), dialogue)
  end)
end

mp.register_event("shutdown", function()
  if startup_timer then
    startup_timer:kill()
    startup_timer = nil
  end
  -- Also while it's still starting, before it has reported ready.
  if server_process then
    mp.msg.info("Shutting down server on mpv exit...")
    mp.abort_async_command(server_process)
  end
end)
