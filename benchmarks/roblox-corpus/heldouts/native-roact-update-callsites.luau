do
    local Roact = requireModule(root.src)
    local Class=Roact.Component:extend("ProbeUpdate")
    local base=Roact.Component
    local sites,trace={},{}
    local instance
    function Class:init()
        instance=self
        self.state={amount=0}
    end
    function Class:__getDerivedState(props,state)
        if debug.info(2,"n")=="__update" then
            table.insert(sites,debug.info(2,"l"))
            table.insert(trace,{"derive",props.sequence,state.amount})
        end
        return base.__getDerivedState(self,props,state)
    end
    function Class:render()
        table.insert(trace,{"render",self.props.sequence,self.state.amount})
        return Roact.createElement("Folder")
    end
    local container=scopes.Instance.new("Folder")
    local handle=Roact.mount(Roact.createElement(Class,{sequence=1}),container,"probe")
    assert(instance.state.amount==0)
    instance:setState({amount=4})
    assert(instance.state.amount==4 and instance.props.sequence==1)
    Roact.update(handle,Roact.createElement(Class,{sequence=2}))
    assert(instance.state.amount==4 and instance.props.sequence==2)
    assert(#sites==2)
    Roact.unmount(handle)
    assert(#container:GetChildren()==0)
    assert(sites[1]==sites[2], "Roact update derivation call site diverged")
    emit("roact.update.shared-site",sites[1]==sites[2],trace)
end
