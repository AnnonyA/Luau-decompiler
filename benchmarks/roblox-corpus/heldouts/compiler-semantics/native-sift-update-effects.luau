local side, file
local effects, thrown = {}, {}
local function trace(...)
    local r=table.pack(...)
    for i=1,r.n do r[i]=tostring(r[i]) end
    effects[#effects+1]=table.concat(r,":",1,r.n)
end
local util, copyToken = {}, {}
local root={Util=util}
local script={Parent={Parent=root,copy=copyToken}}
local function keyname(key)
    return type(key)=="table" and "opaque" or tostring(key)
end
local hits, backing, right, mode
local function copy(source)
    trace("copy",rawequal(source,right))
    local meta={}
    function meta.__index(_,key)
        hits+=1
        trace("read",keyname(key),hits)
        if mode=="read-error" and hits==2 then error(thrown,0) end
        if mode=="flip" and hits>1 then return nil end
        return backing[key]
    end
    function meta.__newindex(_,key,value)
        trace("write",keyname(key),value)
        if mode=="store-error" then error(thrown,0) end
        backing[key]=value
    end
    return setmetatable({},meta)
end
local env=setmetatable({script=script,require=function(key)
    if key==util then return {func={returned=function(value) trace("default",value);return value end}} end
    assert(key==copyToken)
    return copy
end},{__index=getfenv()})
local array=loadFixture("sift/src/Array/update.lua",env)()
local dictionary=loadFixture("sift/src/Dictionary/update.lua",env)()
local function updater(value,key)
    trace("update",value,keyname(key))
    if mode=="update-error" then error(thrown,0) end
    return "updated",nil,"ignored"
end
local function fallback(key)
    trace("fallback",keyname(key))
    if mode=="fallback-error" then error(thrown,0) end
    return nil,19
end
local function check(tag,fn,key,value,scenario,up)
    local input={1,2,3}
    right=setmetatable(input,{__len=function() trace("length");return #input end})
    hits,backing,mode=0,{[3]=value,[key]=value},scenario
    local ok,out=pcall(fn,right,key,up,fallback)
    print(tag,scenario,ok,out==thrown,ok and not rawequal(out,right),table.concat(effects,","))
    table.clear(effects)
end
for _,case in ipairs({
    {"present",true,"ok",updater},{"false",false,"ok",updater},{"missing",nil,"ok",updater},
    {"read",true,"read-error",updater},{"flip",true,"flip",updater},
    {"update",true,"update-error",updater},{"fallback",nil,"fallback-error",updater},
    {"store",true,"store-error",updater},{"default",true,"ok",nil},
}) do
    check("array."..case[1],array,-1,case[2],case[3],case[4])
    check("dictionary."..case[1],dictionary,{},case[2],case[3],case[4])
end
