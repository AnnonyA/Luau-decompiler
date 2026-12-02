return function(root, require, emit, runtime)
    local tag = "CorpusLifecycle"
    local function fixtureSignal()
        local event = runtime.signal()
        function event:Once(cb)
            local connection
            connection = self:Connect(function(...)
                connection:Disconnect()
                cb(...)
            end)
            return connection
        end
        return event
    end
    local added, removed = fixtureSignal(), fixtureSignal()
    runtime.services.CollectionService = {
        GetInstanceAddedSignal = function(_, expected) assert(expected == tag); return added end,
        GetInstanceRemovedSignal = function(_, expected) assert(expected == tag); return removed end,
        GetTagged = function(_, expected) assert(expected == tag); return {} end,
    }
    local Component = require(root.modules.component)
    local folder = runtime.newInstance("Folder", "Ancestor")
    local item = runtime.newInstance("Folder", "Subject", folder)
    item.AncestryChanged = fixtureSignal()
    function item:IsDescendantOf(ancestor)
        local nextParent = self.Parent
        while nextParent do
            if nextParent == ancestor then return true end
            nextParent = nextParent.Parent
        end
        return false
    end
    local lifecycle = {}
    local function collect(phase, instance)
        table.insert(lifecycle, {phase, instance.Instance.Name})
    end
    local cls = Component.new({Tag = tag, Ancestors = {folder}})
    function cls:Construct() collect("construct", self) end
    function cls:Start() collect("start", self) end
    function cls:Stop() collect("stop", self) end
    cls.Started:Connect(function(component) collect("started", component) end)
    cls.Stopped:Connect(function(component) collect("stopped", component) end)
    added:Fire(item)
    runtime.drain()
    local instance = cls:FromInstance(item)
    assert(instance and instance.Instance == item)
    local label = tostring(instance)
    assert(label == "Component<CorpusLifecycle>")
    assert(#cls:GetAll() == 1)
    removed:Fire(item)
    runtime.drain()
    assert(cls:FromInstance(item) == nil and #cls:GetAll() == 0)
    assert(#lifecycle == 5)
    assert(lifecycle[1][1] == "construct" and lifecycle[2][1] == "start" and lifecycle[3][1] == "started" and
        lifecycle[4][1] == "stop" and lifecycle[5][1] == "stopped")
    emit("component.lifecycle", label, lifecycle)
    cls:Destroy()
end
