-- Deterministic Instance/UDim2 subset exercised by the pinned renderer specs.
    local scopes = runtime.fixtureGlobals
    local known = setmetatable({}, {__mode = "k"})
    local methods = {}
    local shared = {}
    local udim = {}
    udim.__eq = function(a,b)
        return a[1]==b[1] and a[2]==b[2] and a[3]==b[3] and a[4]==b[4]
    end
    local function units(a,b,c,d)
        return table.freeze(setmetatable({a,b,c,d},udim))
    end
    scopes.UDim2 = {new=units}
    local validClasses = {Folder=true,ScreenGui=true,Frame=true,IntValue=true,
                          BoolValue=true,ObjectValue=true,StringValue=true,TextLabel=true}
    local specific = {
        IntValue = {Value="number"},
        BoolValue = {Value="boolean"},
        ObjectValue = {Value="Instance"},
        StringValue = {Value="string"},
        Frame = {Size="UDim2"},
        TextLabel = {Size="UDim2",Text="string"},
    }
    local function signal()
        local listeners={}
        local event={}
        function event:Connect(fn)
            local connection={Connected=true}
            function connection:Disconnect() self.Connected=false end
            table.insert(listeners,{connection,fn})
            return connection
        end
        function event:Fire(...)
            for _, pair in ipairs(table.clone(listeners)) do
                if pair[1].Connected then
                    local ok,reason=coroutine.resume(coroutine.create(pair[2]),...)
                    if not ok then error(reason,0) end
                end
            end
        end
        return event
    end
    function methods:GetChildren()
        return table.clone(known[self].children)
    end
    function methods:FindFirstChild(name)
        for _,node in ipairs(known[self].children) do
            if node.Name==name then return node end
        end
    end
    function methods:GetPropertyChangedSignal(key)
        local item=known[self]
        local rule=item.properties[key]
        if not rule then error(key .. " is not a valid member of " .. item.class,0) end
        item.events[key]=item.events[key] or signal()
        return item.events[key]
    end
    function methods:Destroy()
        for _,child in ipairs(self:GetChildren()) do child:Destroy() end
        self.Parent=nil
        known[self].destroyed=true
    end
    function shared.__index(node,key)
        local item=known[node]
        if methods[key] then return methods[key] end
        if key=="ChildAdded" or key=="ChildRemoved" then return item.lifecycle[key] end
        if item.properties[key] then return item.values[key] end
        if type(key)=="string" then
            local child=methods.FindFirstChild(node,key)
            if child then return child end
        end
        error(tostring(key) .. " is not a valid member of " .. item.class,0)
    end
    function shared.__newindex(node,key,value)
        local item=known[node]
        local rule=item.properties[key]
        if not rule then error(tostring(key) .. " is not a valid member of " .. item.class,0) end
        if key=="ClassName" then error("ClassName is read-only",0) end
        local realType=if known[value] then "Instance" elseif getmetatable(value)==udim then "UDim2" else type(value)
        if realType~=rule and not (rule=="Instance" and value==nil) then
            error("invalid " .. key .. " value on " .. item.class,0)
        end
        local prior=item.values[key]
        if prior==value then return end
        if key=="Parent" then
            if item.destroyed then error("cannot reparent a destroyed object",0) end
            if prior then
                local children=known[prior].children
                table.remove(children,table.find(children,node))
            end
            if value then table.insert(known[value].children,node) end
        end
        item.values[key]=value
        if key=="Parent" then
            if prior then known[prior].lifecycle.ChildRemoved:Fire(node) end
            if value then known[value].lifecycle.ChildAdded:Fire(node) end
        end
        if item.events[key] then item.events[key]:Fire() end
    end
    local function newInstance(className)
        assert(validClasses[className],"unsupported class " .. tostring(className))
        local rules={Name="string",ClassName="string",Parent="Instance"}
        for k,v in pairs(specific[className] or {}) do rules[k]=v end
        local instance=setmetatable({},shared)
        local values={Name=if className:match("Value$") then "Value" else className,ClassName=className}
        if className=="Frame" or className=="TextLabel" then values.Size=units(0,100,0,100) end
        if className=="TextLabel" then values.Text="" end
        if className=="IntValue" then values.Value=0 end
        if className=="StringValue" then values.Value="" end
        if className=="BoolValue" then values.Value=false end
        known[instance]={class=className, properties=rules,values=values,children={},events={},lifecycle={ChildAdded=signal(),ChildRemoved=signal()}}
        return instance
    end
    scopes.Instance={new=newInstance}
    scopes.typeof=function(value)
        if known[value] then return "Instance" end
        if getmetatable(value)==udim then return "UDim2" end
        return runtime.typeof(value)
    end
    runtime.services.ReplicatedStorage=newInstance("Folder")
    runtime.services.ReplicatedStorage.Name="ReplicatedStorage"
