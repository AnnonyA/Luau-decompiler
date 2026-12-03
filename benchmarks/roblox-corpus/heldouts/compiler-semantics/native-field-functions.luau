local trace, thrown={},{}
local fail=false
local env=setmetatable({warn=function(msg)
    table.insert(trace,string.match(msg,"^[^\n]+"))
    if fail then error(thrown,0) end
end},{__index=getfenv()})
local instance=loadFixture("roact/src/Logging.lua",env)()
print("name",debug.info(instance.warn,"n"))
local collection=instance.capture(function()
    instance.warn("value %s","one")
    instance.warn("value %s","two")
end)
print("capture",#collection.warnings,collection.warnings[1],collection.warnings[2],#trace)
instance.warn("global %d",4)
fail=true
local ok,reason=pcall(instance.warn,"throws")
print("warn",table.concat(trace,","),ok,reason==thrown)
