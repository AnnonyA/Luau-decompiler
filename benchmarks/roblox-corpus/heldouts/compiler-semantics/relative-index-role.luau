local env=setmetatable({}, {__index=getfenv()})
local function load(name)
    return loadFixture("sift/src/Array/" .. name .. ".lua",env)()
end
local at, remove, set, insert, slice = load("at"), load("removeIndex"), load("set"), load("insert"), load("slice")
local function dump(label, value, after)
    if type(value)=="table" then
        local out={}
        for k,v in ipairs(value) do out[k]=tostring(v) end
        value=table.concat(out,",")
    end
    print(label,value,after)
end
local observed, err = {}, {}
local bad=false
local proxy=setmetatable({},{
    __len=function() table.insert(observed,"len"); if bad then error(err,0) end; return 4 end,
    __index=function(_,k) table.insert(observed,tostring(k)); return k*10 end,
})
dump("negative-access",at(proxy,-1),table.concat(observed,","))
dump("zero-access",at(proxy,0),table.concat(observed,","))
bad=true
local ok,reason=pcall(at,proxy,-2)
dump("throw",ok,reason==err)
local items={"a","b","c","d"}
dump("remove",remove(items,-1),#items)
dump("set",set(items,-2,"x"),#items)
dump("insert",insert(items,-1,"s","t"),#items)
dump("no-insert",rawequal(insert(items,100,"x"),items),#items)
dump("slice",slice(items,-2,0),#items)
dump("holes",table.pack(at(items,-100)).n,at(items,-100)==nil)
