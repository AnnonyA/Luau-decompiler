return function(root, require, emit, ctx)
    local s, globals = ctx.services, ctx.fixtureGlobals
    local serverScriptService = ctx.newInstance("Folder","ServerScriptService")
    s.ServerScriptService = serverScriptService
    local runner=ctx.newInstance("Folder","TestRunner",serverScriptService)
    ctx.link(runner,"Test",root.ci.Test)
    local lighting = ctx.newInstance("Folder","Lighting")
    s.Lighting=lighting
    local workspace = ctx.newInstance("Folder","Workspace")
    local observedByTag, alive, mapped, signals, connections = {}, {}, {}, {}, {}
    local function signal()
        local e=ctx.signal()
        local connect=e.Connect
        function e:Connect(f)
            local connection=connect(self,f)
            connections[connection]=true
            return connection
        end
        function e:Once(f)
            local connection
            connection=self:Connect(function(...)
                connection:Disconnect()
                return f(...)
            end)
            return connection
        end
        signals[e]=true
        return e
    end
    local function tracked(tag)
        local row=observedByTag[tag]
        if not row then row={Added=signal(),Removed=signal(),Active={}};observedByTag[tag]=row end
        return row
    end
    local function included(node)
        while node do
            if node==workspace or node==lighting or node==s.ReplicatedStorage or node==s.Players then return true end
            node=node.Parent
        end
        return false
    end
    local function reconcile(node)
        for tag in pairs(mapped[node]) do
            local watch=tracked(tag)
            local before=watch.Active[node]
            local now=alive[node] and included(node)
            if before and not now then watch.Active[node]=nil;watch.Removed:Fire(node)
            elseif not before and now then watch.Active[node]=true;watch.Added:Fire(node) end
        end
    end
    s.CollectionService = {
        GetInstanceAddedSignal=function(_,tag) return tracked(tag).Added end,
        GetInstanceRemovedSignal=function(_,tag) return tracked(tag).Removed end,
        GetTagged=function(_,tag)
            local found={}
            for node in pairs(tracked(tag).Active) do table.insert(found,node) end
            return found
        end,
        AddTag=function(_,node,tag)
            assert(alive[node], "cannot tag a dead instance")
            mapped[node][tag]=true
            reconcile(node)
        end,
        RemoveTag=function(_,node,tag)
            local row=tracked(tag)
            mapped[node][tag]=nil
            if row.Active[node] then row.Active[node]=nil;row.Removed:Fire(node) end
        end,
    }
    local decorate
    decorate=function(class,parent)
        local instance=ctx.newInstance(class,class)
        alive[instance],mapped[instance]=true,{}
        local base=getmetatable(instance)
        setmetatable(instance,{
            __index=base.__index,
            __newindex=function(node,key,value)
                base.__newindex(node,key,value)
                if key=="Parent" then
                    node.AncestryChanged:Fire(node,value)
                    reconcile(node)
                    for _,child in ipairs(node:GetDescendants()) do
                        if alive[child] then child.AncestryChanged:Fire(child,child.Parent);reconcile(child) end
                    end
                end
            end,
        })
        instance.AncestryChanged=signal()
        instance.Destroying=signal()
        function instance:IsDescendantOf(ancestor)
            local node=self.Parent
            while node do
                if node==ancestor or node==workspace and ancestor==ctx.game then return true end
                node=node.Parent
            end
            return false
        end
        function instance:ClearAllChildren()
            for _,child in ipairs(self:GetChildren()) do child:Destroy() end
        end
        function instance:Clone()
            local copy=decorate(self.ClassName)
            copy.Name=self.Name
            copy.Anchored=self.Anchored
            mapped[copy]=table.clone(mapped[self])
            return copy
        end
        function instance:Destroy()
            if not alive[self] then return end
            self.Destroying:Fire()
            alive[self]=nil
            self:ClearAllChildren()
            self.Parent=nil
        end
        if parent then instance.Parent=parent end
        return instance
    end
    workspace.ClearAllChildren=function(self)
        for _,child in ipairs(self:GetChildren()) do child:Destroy() end
    end
    globals.Instance={new=decorate}
    globals.workspace=workspace
    globals.typeof=function(x)
        if x~=nil and (type(x)=="table" or type(x)=="userdata") then
            if mapped[x] then return "Instance" end
            if signals[x] then return "RBXScriptSignal" end
            if connections[x] then return "RBXScriptConnection" end
        end
        return ctx.typeof(x)
    end
    local RunService=s.RunService
    RunService.Heartbeat=signal()
    RunService.Stepped=signal()
    RunService.RenderStepped=signal()
    local now, tick, routine = 0, 1, {}
    local tasks = {spawn=ctx.task.spawn,cancel=ctx.task.cancel}
    globals.os={clock=function() return now end}
    local function queue(delay,f,...)
        local th=if type(f)=="thread" then f else coroutine.create(f)
        table.insert(routine,{time=now+delay,th=th,payload=table.pack(...)})
        return th
    end
    tasks.defer=function(fn,...) return queue(0,fn,...) end
    tasks.delay=function(dt,fn,...) return queue(math.max(0,dt),fn,...) end
    tasks.wait=function(delay)
        local dt=math.max(1/60, delay or 0)
        queue(dt, coroutine.running(),dt)
        return coroutine.yield()
    end
    globals.task=tasks
    local Test=require(root.ci.Test)
    local result
    tasks.defer(function() result=Test.run({root.modules.component}) end)
    local budget=10000
    while result==nil or #routine>0 do
        budget-=1
        assert(budget>0 and now<60,"component headless scheduler did not drain")
        local slot,row=nil,nil
        for i,job in ipairs(routine) do
            if not row or job.time<row.time then slot,row=i,job end
        end
        local heartbeat=tick/60
        if row and row.time<heartbeat then
            now=row.time
            table.remove(routine,slot)
            if coroutine.status(row.th)=="suspended" then
                tasks.spawn(row.th,table.unpack(row.payload,1,row.payload.n))
            end
        else
            now=heartbeat
            tick+=1
            RunService.Stepped:Fire(now,1/60)
            RunService.Heartbeat:Fire(1/60)
        end
    end
    assert(result,"test runner did not return")
    emit("component.specs",result.AllPass,result.Output)
end
