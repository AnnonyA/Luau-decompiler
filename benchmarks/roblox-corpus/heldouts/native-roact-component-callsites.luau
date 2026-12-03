    local Roact = requireModule(root.src)
    local base = Roact.Component
    local Class = base:extend("NativeSiteProbe")
    local sites, trace = {}, {}
    local function note(name, value)
        table.insert(trace, name .. ":" .. tostring(value))
    end
    function Class:init()
        self.state = {mount=false,update=false}
    end
    function Class:__getDerivedState(props, state)
        if debug.info(2,"n") == "setState" then
            table.insert(sites, debug.info(2,"l"))
            note("derived", props.sequence)
        end
        return base.__getDerivedState(self,props,state)
    end
    function Class:didMount()
        note("mount",self.props.sequence)
        self:setState({mount=true})
    end
    function Class:didUpdate()
        note("update",self.props.sequence)
        if self.props.sequence==2 and not self.state.update then
            self:setState({update=true})
        end
    end
    function Class:render()
        note("render",self.state.mount)
        note("state",self.state.update)
        return Roact.createElement("Folder")
    end
    local container = scopes.Instance.new("Folder")
    local handle = Roact.mount(Roact.createElement(Class,{sequence=1}),container,"probe")
    Roact.update(handle,Roact.createElement(Class,{sequence=2}))
    Roact.unmount(handle)
    assert(#container:GetChildren()==0 and #sites==2, #sites)
    assert(sites[1] == sites[2], "Roact setState derivation call site diverged")
    emit("roact.setstate.shared-site",sites[1]==sites[2],trace)
