local lookup, call, thrown = 0, 0, {}
local fail = false
local base = getfenv()
local env = setmetatable({}, {__index=function(_,key)
    if key=="ipairs" then
        lookup+=1
        return function(t)
            call+=1
            print("ipairs",tostring(t[1]),tostring(t[2]),tostring(t[3]))
            if fail then error(thrown,0) end
            return ipairs(t)
        end
    end
    return base[key]
end})
local code=loadFixture("sift/src/Array/removeIndices.lua",env)
setfenv(code,env)
local remove=code()
local a={"a","b","c","d"}
local packed=table.pack(remove(a,-1,nil,-3))
assert(packed.n==1 and not rawequal(packed[1],a))
print("holes",table.concat(packed[1],","),#a)
print("negative",table.concat(remove(a,-1,-2),","),#a)
print("empty",table.concat(remove(a),","),#a)
fail=true
local ok,reason=pcall(remove,a,0,777)
print("error",ok,reason==thrown)
print("lookup",lookup,call)
