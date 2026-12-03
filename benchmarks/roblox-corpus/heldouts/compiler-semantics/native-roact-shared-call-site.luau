local sites, reads, closed = {}, {}, 0
local sentinel={}
local env = setmetatable({
    script={Parent={Symbol=sentinel}},
    require=function(name)
        assert(name==sentinel)
        return loadFixture("roact/src/Symbol.lua", getfenv())()
    end,
    Instance={new=function(className)
        assert(className=="CacheProbe")
        table.insert(sites, debug.info(2,"l"))
        return setmetatable({Destroy=function(self)
            closed+=1
        end}, {__index=function(_, key)
            table.insert(reads,key)
            if key=="broken" then error(sentinel,0) end
            if key=="unset" then return nil end
            return false
        end})
    end},
},{__index=getfenv()})
local getDefault=loadFixture("roact/src/getDefaultInstanceProperty.lua",env)()
local first=table.pack(getDefault("CacheProbe","unset"))
local second=table.pack(getDefault("CacheProbe","zero"))
local cached=table.pack(getDefault("CacheProbe","unset"))
local falseCached=table.pack(getDefault("CacheProbe","zero"))
assert(first.n==2 and first[1]==true and first[2]==nil)
assert(second.n==2 and second[1]==true and second[2]==false)
assert(cached.n==2 and cached[1]==true and cached[2]==nil)
assert(falseCached.n==2 and falseCached[1]==true and falseCached[2]==false)
local bad, reason = getDefault("CacheProbe","broken")
assert(not bad and reason==sentinel)
bad, reason = getDefault("CacheProbe","broken")
assert(not bad and reason==sentinel)
assert(table.concat(reads,",")=="unset,zero,broken,broken" and closed==4 and #sites==4)
assert(sites[1]==sites[2] and sites[2]==sites[3] and sites[3]==sites[4], "Roact cache miss must use one native call site")
print("same-place",sites[1]==sites[2],sites[2]==sites[3],sites[3]==sites[4])
print("effects",table.concat(reads,","),closed,bad,reason==sentinel)
