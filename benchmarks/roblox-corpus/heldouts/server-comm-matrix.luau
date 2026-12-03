return function(root, require, emit, ctx)
    local player = ctx.services.Players.LocalPlayer
    local parent = ctx.newInstance("Folder","MiddlewareMatrix",ctx.services.ReplicatedStorage)
    local Comm = require(root.modules.comm)
    local trace, thrown = {}, {}
    local function add(value) table.insert(trace,value) end
    local function checkTrace(expected)
        local actual=table.concat(trace,",")
        assert(actual==expected, actual)
        table.clear(trace)
        return actual
    end
    local function handler(sender, name, count, ...)
        assert(sender==player)
        add("handler:"..name..":"..tostring(count)..":"..select("#",...))
        if name=="throw" then error(thrown,0) end
        return name,nil,count,nil
    end
    local function list(label, middleware)
        return setmetatable({middleware},{__len=function()
            add("len:"..label)
            return 1
        end})
    end
    local incoming = list("in",function(sender,args)
        assert(sender==player)
        add("in:"..args[1]..":"..args.n)
        if args[1]=="deny" then return false,"blocked",nil,17,nil end
        if args[1]=="allow" then args[1]="changed" end
        return true
    end)
    local outgoing = list("out",function(sender,args)
        assert(sender==player and args.n==4)
        add("out:"..args[1]..":"..args.n)
        return false,nil,args[1],args[3]+10,nil
    end)
    local function bind(name, ins, outs, expected)
        local rf=Comm.Server.BindFunction(parent,name,handler,ins,outs)
        assert(rf.Name==name and rf.Parent.Name=="RF")
        local observation=checkTrace(expected)
        assert((rf.OnServerInvoke==handler)==(ins==nil and outs==nil))
        return rf,observation
    end
    local raw,t1=bind("Raw",nil,nil,"")
    local inOnly,t2=bind("Inbound",incoming,nil,"len:in")
    local outOnly,t3=bind("Outbound",nil,outgoing,"len:out")
    local both,t4=bind("Both",incoming,outgoing,"len:in,len:out")
    emit("comm-matrix.flags",t1,t2,t3,t4)
    local function rawResult(response,name,value)
        assert(response.n==4 and response[1]==name and response[2]==nil and response[3]==value and response[4]==nil)
    end
    local function outResult(response,name,value)
        assert(response.n==4 and response[1]==nil and response[2]==name and response[3]==value and response[4]==nil)
    end
    local r=table.pack(raw.OnServerInvoke(player,"raw",4,nil,8,nil))
    rawResult(r,"raw",4)
    emit("comm-matrix.raw",r,checkTrace("handler:raw:4:3"))
    r=table.pack(inOnly.OnServerInvoke(player,"allow",5))
    rawResult(r,"changed",5)
    emit("comm-matrix.inbound",r,checkTrace("in:allow:2,handler:changed:5:0"))
    r=table.pack(outOnly.OnServerInvoke(player,"outgoing",6,nil))
    outResult(r,"outgoing",16)
    emit("comm-matrix.outbound",r,checkTrace("handler:outgoing:6:1,out:outgoing:4"))
    r=table.pack(both.OnServerInvoke(player,"allow",7))
    outResult(r,"changed",17)
    emit("comm-matrix.both",r,checkTrace("in:allow:2,handler:changed:7:0,out:changed:4"))
    r=table.pack(both.OnServerInvoke(player,"deny",nil,9,nil))
    rawResult(r,"blocked",17)
    emit("comm-matrix.denied",r,checkTrace("in:deny:4"))
    local ok,err=pcall(both.OnServerInvoke,player,"throw",8)
    assert(not ok and err==thrown)
    emit("comm-matrix.throws",err==thrown,checkTrace("in:throw:2,handler:throw:8:0"))
end
