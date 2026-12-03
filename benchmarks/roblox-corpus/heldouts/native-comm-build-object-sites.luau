return function(root, require, emit, ctx)
    ctx.setRealm("client")
    local Class = require(root.modules.comm.Client.ClientComm)
    local sites, trace = {}, {}
    local inbound, outbound = {}, {}
    local function remote(name, class)
        return setmetatable({class = class, value = name}, {__index = function(self, key)
            if key == "Name" then
                table.insert(trace, "name:" .. self.value)
                return self.value
            end
            if key == "IsA" then
                return function(target, expected)
                    table.insert(trace, target.value .. ":" .. expected)
                    return target.class == expected
                end
            end
        end})
    end
    local entries = {remote("reliable", "RemoteEvent"), remote("unreliable", "UnreliableRemoteEvent"), remote("skip", "Folder")}
    local signalFolder = {GetChildren = function() return entries end}
    local folder = {FindFirstChild = function(_, name) if name == "RE" then return signalFolder end end}
    local instance = {_instancesFolder = folder}
    instance.GetSignal = function(self, name, i, o)
        assert(self == instance and i == inbound and o == outbound)
        table.insert(sites, debug.info(2, "l"))
        table.insert(trace, "signal:" .. name)
        return name, "discarded"
    end
    local result = Class.BuildObject(instance, inbound, outbound)
    assert(result.reliable == "reliable" and result.unreliable == "unreliable" and result.skip == nil and #sites == 2)
    emit("comm.build-object", result, trace, sites[1] == sites[2])
end
