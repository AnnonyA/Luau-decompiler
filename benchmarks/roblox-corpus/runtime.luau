return function(files, scenario, rootName, aliases)
    local queue = {}
    local task = {}
    local function resume(thread, ...)
        local ok, failure = coroutine.resume(thread, ...)
        if not ok then error(failure, 0) end
        return thread
    end
    function task.spawn(fn, ...)
        return resume(if type(fn) == "thread" then fn else coroutine.create(fn), ...)
    end
    function task.defer(fn, ...)
        local thread = if type(fn) == "thread" then fn else coroutine.create(fn)
        table.insert(queue, {thread, table.pack(...)})
        return thread
    end
    function task.delay(_, fn, ...)
        return task.defer(fn, ...)
    end
    function task.wait()
        local running = coroutine.running()
        task.defer(running, 0)
        return coroutine.yield()
    end
    function task.cancel(thread)
        coroutine.close(thread)
    end
    local function signal()
        local listeners = {}
        return {
            Connect = function(_, fn)
                local connection = {Connected = true}
                function connection:Disconnect() self.Connected = false end
                table.insert(listeners, {connection, fn})
                return connection
            end,
            Fire = function(_, ...)
                for _, row in ipairs(table.clone(listeners)) do
                    if row[1].Connected then row[2](...) end
                end
            end,
        }
    end
    local methods = {}
    function methods:GetChildren()
        local children = {}
        for _, child in pairs(rawget(self, "_children")) do table.insert(children, child) end
        table.sort(children, function(a, b) return a.Name < b.Name end)
        return children
    end
    function methods:GetDescendants()
        local result = {}
        for _, child in ipairs(self:GetChildren()) do
            table.insert(result, child)
            for _, node in ipairs(child:GetDescendants()) do table.insert(result, node) end
        end
        return result
    end
    function methods:FindFirstChild(name)
        return rawget(self, "_children")[name]
    end
    function methods:WaitForChild(name)
        return assert(self:FindFirstChild(name), "missing child: " .. name)
    end
    function methods:IsA(className)
        return self.ClassName == className
    end
    function methods:GetFullName()
        return if self.Parent then self.Parent:GetFullName() .. "." .. self.Name else self.Name
    end
    function methods:Destroy()
        self.Parent = nil
    end
    local nodeMeta = {}
    function nodeMeta.__index(node, name)
        return methods[name] or node._children[name]
    end
    function nodeMeta.__newindex(node, name, value)
        if name == "Name" then
            local parent = rawget(node, "_parent")
            if parent then parent._children[node.Name] = nil end
            rawset(node, "_name", value)
            if parent then parent._children[value] = node end
        elseif name == "Parent" then
            local old = rawget(node, "_parent")
            if old then old._children[node.Name] = nil end
            rawset(node, "_parent", value)
            if value then value._children[node.Name] = node end
        else rawset(node, name, value) end
    end
    local originalIndex = nodeMeta.__index
    function nodeMeta.__index(node, name)
        if name == "Parent" then return rawget(node, "_parent") end
        if name == "Name" then return rawget(node, "_name") end
        return originalIndex(node, name)
    end
    local localPlayer
    local function newNode(className, name, parent)
        local node = setmetatable({ClassName = className, _name = name or className, _children = {}}, nodeMeta)
        if className == "RemoteFunction" then
            function node:InvokeServer(...) return self.OnServerInvoke(localPlayer, ...) end
        elseif className == "RemoteEvent" or className == "UnreliableRemoteEvent" then
            node.OnClientEvent, node.OnServerEvent = signal(), signal()
            function node:FireServer(...) task.defer(self.OnServerEvent.Fire, self.OnServerEvent, localPlayer, ...) end
            function node:FireClient(player, ...) if player == localPlayer then task.defer(self.OnClientEvent.Fire, self.OnClientEvent, ...) end end
            function node:FireAllClients(...) task.defer(self.OnClientEvent.Fire, self.OnClientEvent, ...) end
        elseif className == "BindableEvent" then
            node.Event = signal()
            function node:Fire(...) self.Event:Fire(...) end
        end
        node.Parent = parent
        return node
    end
    local runService = {Heartbeat = signal()}
    runService.Stepped = runService.Heartbeat
    function runService:IsServer() return not self.client end
    function runService:IsClient() return self.client == true end
    function runService:IsStudio() return false end
    function runService:IsRunning() return true end
    local services = {RunService = runService, ReplicatedStorage = newNode("Folder", "ReplicatedStorage"), ServerStorage = newNode("Folder", "ServerStorage"), Players = newNode("Folder", "Players")}
    localPlayer = newNode("Player", "LocalPlayer", services.Players)
    services.Players.LocalPlayer = localPlayer
    services.Players.PlayerRemoving = signal()
    function services.Players:GetPlayers() return {localPlayer} end
    -- TableUtil imports these at load; JSON is outside the covered scenario.
    services.HttpService = {}
    local Random = {}
    function Random.new(seed)
        local n = math.floor(seed or 1) % 2147483647
        if n == 0 then n = 1 end
        local rng = {}
        function rng:NextNumber(low, high)
            n = n * 48271 % 2147483647
            return (low or 0) + ((high or 1) - (low or 0)) * (n / 2147483647)
        end
        function rng:NextInteger(low, high)
            return math.floor(self:NextNumber(low, high + 1))
        end
        return rng
    end
    local game = {}
    function game:GetService(name) return assert(services[name], "unsupported Roblox service " .. name) end
    local function drain()
        local n = 0
        while #queue > 0 do
            local entry = table.remove(queue, 1)
            if coroutine.status(entry[1]) == "suspended" then task.spawn(entry[1], table.unpack(entry[2], 1, entry[2].n)) end
            n += 1
            assert(n < 5000, "scheduler queue did not drain")
        end
    end
    local function flush()
        drain()
        runService.Heartbeat:Fire(1 / 60)
        drain()
    end
    local function encode(x, stack)
        local kind = type(x)
        if kind == "nil" then return "nil" end
        if kind == "string" then return string.format("%q", x) end
        if kind == "number" or kind == "boolean" then return tostring(x) end
        if kind ~= "table" then error("unsupported observation " .. kind) end
        stack = stack or {}
        assert(not stack[x], "cyclic observation")
        stack[x] = true
        local entries = {}
        for k, v in pairs(x) do
            assert(type(k) == "string" or type(k) == "number" or type(k) == "boolean", "opaque observation key")
            table.insert(entries, encode(k, stack) .. "=" .. encode(v, stack))
        end
        stack[x] = nil
        table.sort(entries)
        return "{" .. table.concat(entries, ",") .. "}"
    end
    local function emit(label, ...)
        local out = {}
        for i = 1, select("#", ...) do
            local value = select(i, ...)
            out[i] = encode(value)
        end
        print("OBS", label, #out, table.concat(out, "\t"))
    end
    local universe = newNode("Folder", "corpus")
    local function nodeAt(parts)
        local node = universe
        for _, part in ipairs(parts) do
            local child = node:FindFirstChild(part)
            if not child then child = newNode("Folder", part, node) end
            node = child
        end
        return node
    end
    for _, path in ipairs(files) do
        local chunks = string.split(path, "/")
        local name = table.remove(chunks)
        name = (string.gsub(name, "%.luau?$", ""))
        if name ~= "init" then table.insert(chunks, name) end
        local node = nodeAt(chunks)
        assert(not node.Chunk, "duplicate module " .. path)
        node.Chunk = path
        node.ClassName = "ModuleScript"
    end
    for _, alias in ipairs(aliases) do
        local parent = nodeAt(string.split(alias[1], "/"))
        local target = nodeAt(string.split(alias[3], "/"))
        assert(target.Chunk, "alias does not name a module: " .. alias[3])
        -- Use the real module node for script.Parent and shared module identity.
        parent._children[alias[2]] = target
    end
    local fixturePrint = print
    local function observeScriptPrint(callback)
        assert(type(callback) == "function", "expected a print witness")
        fixturePrint = callback
    end
    local function link(parent, alias, target)
        assert(target.Chunk, "alias does not name a corpus module")
        parent._children[alias] = target
    end
    local byRealm, loadingByRealm = {server = {}, client = {}}, {server = {}, client = {}}
    local visited, realm, shared = {}, "server", getfenv()
    local function setRealm(which)
        assert(byRealm[which], "unsupported realm")
        realm, runService.client = which, which == "client"
    end
    local robloxDebug = table.clone(debug)
    robloxDebug.setmemorycategory = function() end
    robloxDebug.resetmemorycategory = function() end
    local function robloxTypeof(value)
        if type(value) == "table" and getmetatable(value) == nodeMeta then return "Instance" end
        return typeof(value)
    end
    local fixtureGlobals = {}
    local function requireModule(module)
        assert(type(module) == "table" and module.Chunk, "expected a loaded module")
        local caches, loading = byRealm[realm], loadingByRealm[realm]
        if caches[module] then return table.unpack(caches[module], 1, caches[module].n) end
        assert(not loading[module], "cyclic require " .. module.Chunk)
        loading[module] = true
        local env = setmetatable({
            script = module,
            require = requireModule,
            game = game,
            task = task,
            debug = robloxDebug,
            Random = Random,
            spawn = task.defer,
            wait = task.wait,
            delay = task.delay,
            typeof = robloxTypeof,
            Instance = {new = function(className, parent) return newNode(className, className, parent) end},
            warn = function(...) emit("warn", ...) end,
            print = function(...) fixturePrint(...) end,
            tick = function() return 0 end,
            workspace = newNode("Folder", "Workspace"),
        }, {__index = shared})
        for key, value in pairs(fixtureGlobals) do env[key] = value end
        visited[module.Chunk] = true
        local values = table.pack(loadFixture(module.Chunk, env)())
        caches[module] = values
        loading[module] = nil
        return table.unpack(values, 1, values.n)
    end
    scenario(nodeAt({rootName}), requireModule, emit, {
        game = game, task = task, flush = flush, drain = drain, signal = signal, services = services,
        newInstance = newNode, typeof = robloxTypeof, setRealm = setRealm, encode = encode,
        link = link, observeScriptPrint = observeScriptPrint, fixtureGlobals = fixtureGlobals,
    })
    local names = {}
    for name in pairs(visited) do table.insert(names, name) end
    table.sort(names)
    for _, name in ipairs(names) do print("COVERED", name) end
    assert(#names > 0, "scenario loaded no corpus modules")
    print("DONE")
end
