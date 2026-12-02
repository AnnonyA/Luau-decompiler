-- Knit 1.7.0 with the pinned real Comm, Signal, Option, and Promise modules.
-- Only Roblox infrastructure is emulated. This suite does not model Roblox
-- replication, packet loss, the engine's timing, or multiple real clients.
return function(root, require, emit, runtime)
	local function absent(fn, needle)
		local ok, err = pcall(fn)
		return not ok and string.find(tostring(err), needle, 1, true) ~= nil
	end

	local function watch(promise)
		local record = { status = "pending" }
		promise:andThen(function(...)
			record.status = "resolved"
			record.values = table.pack(...)
		end, function(reason)
			record.status = "rejected"
			record.reason = reason
		end)
		return record
	end

	local knitModule = root.src
	runtime.setRealm("server")
	local Knit = require(knitModule)
	assert(Knit == require(knitModule.KnitServer), "server entry point did not select KnitServer")
	assert(Knit.Util == root, "unexpected package parent for real Comm and Promise")
	assert(absent(function()
		Knit.GetService("Missing")
	end, "until Knit has been started"))

	local calls = {}
	local phases = {}
	local reliable = Knit.CreateSignal()
	local unreliable = Knit.CreateUnreliableSignal()
	local property = Knit.CreateProperty("ready")
	assert(reliable == Knit.CreateSignal() and reliable ~= unreliable)
	assert(property ~= Knit.CreateProperty("ready"))

	local service = Knit.CreateService({
		Name = "CorpusService",
		Client = {
			Echo = reliable,
			Telemetry = unreliable,
			Status = property,
		},
		Middleware = {
			Inbound = {
				function(player, args)
					table.insert(calls, "server-in")
					if args[1] == "blocked" then
						return false, "denied", nil, 17
					end
					-- Numeric method traffic only; allow property handshakes
					-- and signal payloads to flow with their actual arities.
					if type(args[1]) == "number" then
						args[1] += 3
					end
					return true
				end,
			},
			Outbound = {
				function(player, args)
					table.insert(calls, "server-out")
					if type(args[1]) == "number" then
						args[1] *= 2
					end
					return true
				end,
			},
		},
	})
	assert(service.Client.Server == service)
	assert(absent(function()
		Knit.CreateService({ Name = service.Name })
	end, "already exists"))
	assert(absent(function()
		Knit.CreateService({ Name = "" })
	end, "non-empty string"))

	function service.Client:Compute(player, input)
		assert(self.Server == service)
		assert(player.Name == runtime.game:GetService("Players").LocalPlayer.Name)
		table.insert(calls, "method")
		return input + 1, "second"
	end

	function service:KnitInit()
		table.insert(phases, "server-init")
		self.Client.Echo:Connect(function(player, value)
			self.Client.Echo:Fire(player, value:lower())
		end)
	end

	function service:KnitStart()
		table.insert(phases, "server-start")
	end

	-- Separate these calls from the original full-override service.
	local fallbackCalls = {}
	local function mark(label)
		return function()
			table.insert(fallbackCalls, label)
			return true
		end
	end
	local partial = Knit.CreateService({
		Name = "CorpusPartial",
		Middleware = { Inbound = { mark("server-local-in") } },
	})
	local default = Knit.CreateService({ Name = "CorpusDefault" })
	function partial.Client:FallbackProbe(_, value)
		table.insert(fallbackCalls, "partial")
		return value
	end
	function default.Client:FallbackProbe(_, value)
		table.insert(fallbackCalls, "default")
		return value
	end

	local globalServerMiddleware = 0
	local waitingServer = watch(Knit.OnStart())
	local serverStart = watch(Knit.Start({
		Middleware = {
			Inbound = {
				function()
					globalServerMiddleware += 1
					table.insert(fallbackCalls, "server-global-in")
					return true
				end,
				Outbound = { mark("server-global-out") },
		},
			Outbound = { mark("server-global-out") },
		},
	}))
	runtime.flush()
	assert(waitingServer.status == "resolved" and serverStart.status == "resolved", "server lifecycle did not settle")
	assert(table.concat(phases, ",") == "server-init,server-start")
	assert(Knit.GetService(service.Name) == service and table.isfrozen(Knit.GetServices()))
	assert(absent(function()
		Knit.CreateService({ Name = "TooLate" })
	end, "after calling"))
	local lateServer = watch(Knit.OnStart())
	local duplicateServer = watch(Knit.Start())
	runtime.flush()
	assert(lateServer.status == "resolved")
	assert(duplicateServer.status == "rejected" and duplicateServer.reason == "Knit already started")
	assert(knitModule:FindFirstChild("Services") ~= nil, "server did not expose its remotes")
	emit("knit-server-lifecycle", phases, serverStart.status, waitingServer.status, lateServer.status, duplicateServer.reason)

	-- The real Comm.Util checks the side at module initialization. The runner
	-- must preserve the instance tree but load distinct per-side module caches.
	runtime.setRealm("client")
	local Client = require(knitModule)
	assert(Client == require(knitModule.KnitClient), "client entry point did not select KnitClient")
	assert(absent(function()
		Client.GetService(service.Name)
	end, "until Knit has been started"))
	local controller = Client.CreateController({ Name = "CorpusController" })
	assert(Client.GetController(controller.Name) == controller)
	assert(absent(function()
		Client.CreateController({ Name = controller.Name })
	end, "already exists"))
	function controller:KnitInit()
		table.insert(phases, "client-init")
	end
	function controller:KnitStart()
		table.insert(phases, "client-start")
	end

	local globalClientMiddleware = 0
	local waitingClient = watch(Client.OnStart())
	local clientStart = watch(Client.Start({
		ServicePromises = true,
		Middleware = {
			Outbound = { function()
				globalClientMiddleware += 1
				table.insert(fallbackCalls, "client-global-out")
				return true
			end },
			Inbound = { mark("client-global-in") },
		},
		PerServiceMiddleware = {
			CorpusPartial = { Outbound = { mark("client-local-out") } },
			CorpusService = {
				Outbound = { function(args)
					table.insert(calls, "client-out")
					if type(args[1]) == "number" then
						args[1] += 2
					end
					return true
				end },
				Inbound = { function(args)
					table.insert(calls, "client-in")
					if type(args[1]) == "number" then
						args[1] += 5
					end
					return true
				end },
			},
		},
	}))
	runtime.flush()
	assert(waitingClient.status == "resolved" and clientStart.status == "resolved", "client lifecycle did not settle")
	assert(table.concat(phases, ",") == "server-init,server-start,client-init,client-start")
	assert(table.isfrozen(Client.GetControllers()))
	local lateClient = watch(Client.OnStart())
	local duplicateClient = watch(Client.Start())
	runtime.flush()
	assert(lateClient.status == "resolved")
	assert(duplicateClient.status == "rejected" and duplicateClient.reason == "Knit already started")
	emit("knit-client-lifecycle", phases, clientStart.status, waitingClient.status, lateClient.status, duplicateClient.reason)

	local api = Client.GetService(service.Name)
	assert(Client.GetService(service.Name) == api, "reflected object was not cached")
	runtime.flush() -- drain real Comm's property readiness handshake
	table.clear(calls)
	local query = watch(api:Compute(10))
	runtime.flush()
	assert(query.status == "resolved" and query.values.n == 2)
	assert(query.values[1] == 37 and query.values[2] == "second")
	assert(table.concat(calls, ",") == "client-out,server-in,method,server-out,client-in")
	emit("knit-method-middleware", calls, table.unpack(query.values, 1, query.values.n))

	table.clear(calls)
	local blocked = watch(api:Compute("blocked"))
	runtime.flush()
	assert(blocked.status == "resolved" and blocked.values.n == 3)
	assert(blocked.values[1] == "denied" and blocked.values[2] == nil and blocked.values[3] == 17)
	assert(table.concat(calls, ",") == "client-out,server-in,client-in")
	emit("knit-middleware-short-circuit", calls, table.unpack(blocked.values, 1, blocked.values.n))

	local echoed
	local echoConnection = api.Echo:Connect(function(value)
		echoed = value
	end)
	api.Echo:Fire("HeLLo")
	runtime.flush()
	assert(echoed == "hello")
	echoConnection:Disconnect()
	api.Echo:Fire("Ignored")
	runtime.flush()
	assert(echoed == "hello")
	local telemetry
	local telemetryConnection = api.Telemetry:Connect(function(value)
		telemetry = value
	end)
	service.Client.Telemetry:FireAll("sample")
	runtime.flush()
	assert(telemetry == "sample")
	telemetryConnection:Disconnect()
	emit("knit-signal-loopback", echoed, telemetry)

	local values = {}
	assert(api.Status:IsReady() and api.Status:Get() == "ready")
	local propertyConnection = api.Status:Observe(function(value)
		table.insert(values, value)
	end)
	runtime.flush()
	service.Client.Status:Set("published")
	runtime.flush()
	service.Client.Status:Set("published")
	runtime.flush()
	assert(table.concat(values, ",") == "ready,published")
	assert(api.Status:Get() == "published" and service.Client.Status:Get() == "published")
	propertyConnection:Disconnect()
	assert(globalServerMiddleware == 0 and globalClientMiddleware == 0)
	emit("knit-property-and-overrides", values, globalServerMiddleware, globalClientMiddleware)

	local function observeFallback(serviceName, expected)
		table.clear(fallbackCalls)
		local record = watch(Client.GetService(serviceName):FallbackProbe("payload"))
		runtime.flush()
		assert(record.status == "resolved" and record.values.n == 1 and record.values[1] == "payload")
		local trace = table.concat(fallbackCalls, ",")
		assert(trace == expected, trace)
		return trace
	end
	local partialTrace = observeFallback(partial.Name, "client-local-out,server-local-in,partial,server-global-out")
	local defaultTrace = observeFallback(default.Name, "client-global-out,server-global-in,default,server-global-out,client-global-in")
	emit("knit-fallback-by-direction", partialTrace, defaultTrace)

	local commClient = require(root.Comm.Client)
	local remoteParent = knitModule.Services:FindFirstChild(default.Name)
	assert(remoteParent ~= nil)
	local denied = 0
	local deny = { function(args)
		assert(args.n == 1 and args[1] == "payload")
		denied += 1
		return false, "local", nil, 17, nil
	end }
	local sync = commClient.GetFunction(remoteParent, "FallbackProbe", false, deny)
	local async = commClient.GetFunction(remoteParent, "FallbackProbe", true, deny)
	local raw = table.pack(sync("payload"))
	assert(raw.n == 4 and raw[1] == "local" and raw[2] == nil and raw[3] == 17 and raw[4] == nil)
	local promise = watch(async("payload"))
	runtime.flush()
	assert(denied == 2 and promise.status == "pending")
	emit("comm-client-denial-return-ownership", raw, denied, promise.status)

end
