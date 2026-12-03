local env=setmetatable({}, {__index=getfenv()})
local O=loadFixture("rbxutil/modules/option/init.luau",env)()
local none=O.None
local a,b=O.Some(false),O.Some("b")
local m=table.pack(a:XOr(none))
print("identity",m.n,rawequal(m[1],a),rawequal(none:XOr(b),b),rawequal(a:XOr(b),none),rawequal(none:XOr(none),none))
local calls, err = {}, {}
local function operand(label, value, raises)
    return {IsSome=function(self) table.insert(calls,label); if raises then error(err,0) end; return value end}
end
local function side(flagA,flagB,throwsA,throwsB)
    table.clear(calls)
    local x,y=operand("left",flagA,throwsA),operand("right",flagB,throwsB)
    local result=table.pack(pcall(a.XOr,x,y))
    local object=result[2]
    print("branch",table.concat(calls,":"),result.n,result[1],rawequal(object,none),rawequal(object,x),rawequal(object,y),rawequal(object,err))
end
side(true,false,false,false)
side(false,true,false,false)
side("truthy",false,false,false)
side(nil,false,false,false)
side(false,false,true,true)
side(false,false,false,true)
local seen = false
local filtered=a:Filter(function(value) seen=value==false; return true end)
print("filter",seen,rawequal(filtered,a),rawequal(none:Filter(function() error(err,0) end),none))
