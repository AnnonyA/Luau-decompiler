do
    local sites,trace={},{}
    local boundary={}
    local allowDiagnosticReturn=true
    local Roact=requireModule(root.src)
    local environment=getfenv(Roact.Component.setState)
    local oldError=environment.error
    environment.error=function(message,level)
        if allowDiagnosticReturn and level==2 then
            table.insert(trace,"diagnostic")
            return
        end
        if not allowDiagnosticReturn and level==2 then error(boundary,0) end
        error(message,level)
    end
    local Phase=requireModule(root.src.ComponentLifecyclePhase)
    local Class=Roact.Component:extend("ProbeSetState")
    local instance
    function Class:init() instance=self;self.state={amount=1} end
    function Class:render() return Roact.createElement("Folder") end
    local container=scopes.Instance.new("Folder")
    local handle=Roact.mount(Roact.createElement(Class,{sequence=1}),container,"probe")
    local internal
    for key,value in pairs(instance) do
        if type(value)=="table" and value.lifecyclePhase==Phase.Idle then internal=value;break end
    end
    assert(internal)
    local function noop(state,props)
        assert(state==instance.state and props==instance.props)
        table.insert(sites,debug.info(2,"l"))
        table.insert(trace,"updater")
        return nil
    end
    internal.lifecyclePhase=Phase.ShouldUpdate
    instance:setState(noop)
    internal.lifecyclePhase=Phase.Idle
    instance:setState(noop)
    internal.lifecyclePhase=Phase.WillUnmount
    instance:setState(noop)
    assert(#sites==2)
    allowDiagnosticReturn=false
    internal.lifecyclePhase=Phase.Render
    local ok,err=pcall(instance.setState,instance,noop)
    assert(not ok and err==boundary and #sites==2)
    allowDiagnosticReturn=true
    internal.lifecyclePhase=Phase.Idle
    local merges, amounts = {}, {}
    instance.__update = function(self, props, state)
        assert(self==instance and props==nil)
        table.insert(merges,debug.info(2,"l"))
        table.insert(amounts,state.amount)
    end
    instance:setState(function() return {amount=4} end)
    instance:setState({amount=5})
    instance:setState(false)
    instance:setState(function() return nil,"ignored" end)
    assert(#merges==3 and amounts[1]==4 and amounts[2]==5 and amounts[3]==1)
    instance.__update = nil
    Roact.unmount(handle)
    environment.error=oldError
    assert(#container:GetChildren()==0)
    assert(sites[1]==sites[2] and merges[1]==merges[2] and merges[2]==merges[3],
        "Roact setState join witnesses diverged")
    emit("roact.setstate.nil-phi",merges[1]==merges[2],merges[2]==merges[3],amounts,trace)
end
