    local manager = requireModule(root.src.SingleEventManager)
    local api = requireModule(root.src)
    local sites, targets, observations = {}, {}, {}
    local new = manager.new
    manager.new = function(target)
        table.insert(sites,debug.info(2,"l"))
        table.insert(targets,target)
        return new(target)
    end
    local parent = scopes.Instance.new("Folder")
    local first = api.mount(api.createElement("Frame",{
        [api.Event.ChildAdded] = function(host, child)
            table.insert(observations,"event:"..host.Name..":"..child.Name)
        end,
    }),parent,"event")
    local second = api.mount(api.createElement("Frame",{
        [api.Change.Name] = function(host)
            table.insert(observations,"change:"..host.Name)
        end,
    }),parent,"change")
    assert(#sites==2 and targets[1]==parent.event and targets[2]==parent.change)
    local child=scopes.Instance.new("Folder")
    child.Name="attached"
    child.Parent=targets[1]
    targets[2].Name="renamed"
    assert(table.concat(observations,",")=="event:event:attached,change:renamed")
    api.unmount(first)
    api.unmount(second)
    assert(#parent:GetChildren()==0)
    assert(sites[1] == sites[2], "event and change must allocate at one native call site")
    emit("roact.renderer.shared-site",sites[1]==sites[2],observations)
    manager.new = new
