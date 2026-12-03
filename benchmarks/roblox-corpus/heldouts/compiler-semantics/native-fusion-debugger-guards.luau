local trace = {}
local thrown = {}
local sentinel = {}
local token = {}
local pathSentinel = {}
local module = "fusion/src/Types.luau"
local env
env = setmetatable({
    script = {Parent = {Types = pathSentinel}},
    require = function(path)
        assert(path == pathSentinel)
        table.insert(trace, "require")
        return loadFixture(module, getfenv())()
    end,
}, {__index = getfenv()})
local Debugger = loadFixture("fusion/src/ExternalDebug.luau", env)()
assert(select("#", Debugger.trackScope(nil)) == 0)
assert(select("#", Debugger.untrackScope(nil)) == 0)
assert(#trace == 1)
print("inactive", table.concat(trace, ","))

local function provider(label, fails)
    return setmetatable({}, {__index = function(_, key)
        table.insert(trace, label..":"..key)
        return function(scope)
            if key == "trackScope" then
                assert(scope == sentinel or scope == token)
                table.insert(trace, if scope == sentinel then "one" else "two")
                if fails then error(thrown, 0) end
            else
                assert(scope == nil)
            end
            return "ignored", nil, 7
        end
    end})
end

local first, second = provider("first", false), provider("second", true)
assert(Debugger.setDebugger(first) == nil)
assert(select("#", Debugger.trackScope(sentinel)) == 0)
assert(select("#", Debugger.untrackScope(token)) == 0)
assert(table.concat(trace, ",") == "require,first:startDebugging,first:trackScope,one,first:trackScope,two")
print("active", table.concat(trace, ","))

assert(Debugger.setDebugger(second) == first)
local ok, reason = pcall(Debugger.untrackScope, token)
assert(not ok and reason == thrown)
print("throws", ok, reason == thrown, table.concat(trace, ","))

assert(Debugger.setDebugger(nil) == second)
local count = #trace
Debugger.trackScope(nil)
Debugger.untrackScope(nil)
assert(trace[count] == "second:stopDebugging" and #trace == count)
print("restored", count, trace[count])
