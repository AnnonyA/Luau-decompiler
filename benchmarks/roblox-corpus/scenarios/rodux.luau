-- Exercises observable Rodux behaviour in a deterministic Luau CLI host.
-- Keep errors comparable without using host-specific stack lines or addresses.
return function(root, requireModule, emit, runtime)
	local Rodux = requireModule(root.src)
	local NoYield = requireModule(root.src.NoYield)
	local Signal = requireModule(root.src.Signal)
	local logger = requireModule(root.src.loggerMiddleware)
	local prettyPrint = requireModule(root.src.prettyPrint)

	local function contains(value, fragment)
		return string.find(tostring(value), fragment, 1, true) ~= nil
	end

	local function rejects(callback, fragment)
		local ok, reason = pcall(callback)
		return not ok and contains(reason, fragment)
	end

	-- Preserve explicit nil arguments and the identity of an action payload.
	local payload = { type = "old" }
	local actionCreator = Rodux.makeActionCreator("Add", function(...)
		payload.args = table.pack(...)
		return payload
	end)
	local action = actionCreator(2, nil, false, nil)
	emit("action", actionCreator.name, action == payload, action.type, action.args.n,
		action.args[1], action.args[2], action.args[3], action.args[4])
	emit("action.errors",
		rejects(function() Rodux.makeActionCreator(false, function() end) end, "Expected a string name"),
		rejects(function() Rodux.makeActionCreator("X", nil) end, "Expected a function"),
		rejects(function() Rodux.makeActionCreator("X", function() return 42 end)() end, "must return a table"))

	local defaults = { ready = false }
	local keep = Rodux.createReducer(defaults, {})
	local counter = Rodux.createReducer(0, {
		Add = function(state, a) return state + a.args[1] end,
		Clear = function() return nil end,
	})
	local bool = Rodux.createReducer(true, {
		Toggle = function(state) return not state end,
	})
	local top = Rodux.combineReducers({ count = counter, flag = bool, keep = keep })
	local initial = top(nil, { type = "Unknown" })
	local afterAdd = top(initial, action)
	local afterToggle = top(afterAdd, { type = "Toggle" })
	local afterClear = top(afterToggle, { type = "Clear" })
	local afterReset = top(afterClear, { type = "Unknown" })
	emit("reducers", initial.count, initial.flag, initial.keep == defaults, afterAdd.count,
		afterAdd ~= initial, initial.count, afterToggle.flag, afterClear.count, afterReset.count,
		afterReset.flag, afterReset.keep == defaults)
	emit("reducers.on-nil", counter(nil, action), bool(false, { type = "Toggle" }),
		keep(nil, { type = "Unknown" }) == defaults)

	local function numeric(state, a)
		state = state or 0
		if a.type == "Add" then
			return state + a.by
		end
		return state
	end

	-- A nested dispatch from an event handler is delivered on the next flush,
	-- and the prior-state object must correspond to the current notification.
	local changes, initTypes = {}, {}
	local store = Rodux.Store.new(function(state, a)
		table.insert(initTypes, a.type)
		return numeric(state, a)
	end, 5)
	local listen = store.changed:connect(function(current, prior)
		table.insert(changes, { current, prior })
		if current == 10 then
			store:dispatch({ type = "Add", by = 4 })
		end
	end)
	runtime.flush()
	emit("store.init", store:getState(), #changes, initTypes[1], #initTypes)
	store:dispatch({ type = "Add", by = 2 })
	store:dispatch({ type = "Add", by = 3 })
	emit("store.before-flush", store:getState(), #changes)
	runtime.flush()
	emit("store.first-flush", store:getState(), #changes, changes[1][1], changes[1][2])
	store:flush()
	emit("store.second-flush", store:getState(), #changes, changes[2][1], changes[2][2])
	listen.disconnect()
	store:dispatch({ type = "Add", by = 1 })
	runtime.flush()
	emit("store.disconnected", store:getState(), #changes)
	local stopCount = 0
	store.changed:connect(function() stopCount += 1 end)
	store:dispatch({ type = "Add", by = 1 })
	store:destruct()
	runtime.flush()
	emit("store.destructed", stopCount, store:getState())
	emit("store.validation",
		rejects(function() Rodux.Store.new(nil) end, "Bad argument #1"),
		rejects(function() Rodux.Store.new(numeric, nil, false) end, "Bad argument #3"),
		rejects(function() Rodux.Store.new(numeric, nil, { false }) end, "at index 1"),
		rejects(function() Rodux.Store.new(numeric, nil, nil, nil, {}) end, "Bad argument #5"))

	local hookEvents = {}
	local devtoolsStore = Rodux.Store.new(numeric, 10, nil, nil, {
		__className = "Devtools",
		_hookIntoStore = function(self, tracked)
			table.insert(hookEvents, self.__className)
			local original = tracked._reducer
			tracked._reducer = function(state, a)
				table.insert(hookEvents, a.type)
				return original(state, a)
			end
		end,
	})
	devtoolsStore:dispatch({ type = "Add", by = 3 })
	emit("store.devtools", table.concat(hookEvents, ","), devtoolsStore:getState())
	devtoolsStore:destruct()

	-- Middleware observes the same store and nesting order; one branch
	-- returns fixed and open results, including internal and trailing nils.
	local flow = {}
	local function middleware(name)
		return function(nextDispatch, tracked)
			table.insert(flow, name .. ":setup")
			return function(a)
				table.insert(flow, name .. ":in:" .. a.type)
				local results = table.pack(nextDispatch(a))
				table.insert(flow, name .. ":out:" .. tracked:getState())
				return table.unpack(results, 1, results.n)
			end
		end
	end
	local function intercept(nextDispatch)
		return function(a)
			if a.type == "Query" then
				return "value", nil, false, nil
			end
			return nextDispatch(a)
		end
	end
	local middlewareStore = Rodux.Store.new(numeric, 1, {
		middleware("outer"), middleware("inner"), intercept,
	})
	middlewareStore:dispatch({ type = "Add", by = 2 })
	local result = table.pack(middlewareStore:dispatch({ type = "Query" }))
	emit("middleware.order", table.concat(flow, ","), middlewareStore:getState())
	emit("middleware.arity", result.n, table.unpack(result, 1, result.n))
	middlewareStore:destruct()

	-- Real bundled thunk middlewares (default and injected extra argument).
	local thunkEvents, extra = {}, { amount = 6 }
	local function reductionError(state, a, diagnostic)
		table.insert(thunkEvents, { state, type(a), diagnostic.message, contains(diagnostic.thrownValue, "thunk-token") })
	end
	local thunkStore = Rodux.Store.new(numeric, 2, {
		Rodux.makeThunkMiddleware(extra),
	}, { reportReducerError = reductionError })
	local thunkValue = thunkStore:dispatch(function(tracked, injected)
		tracked:dispatch({ type = "Add", by = injected.amount })
		return injected == extra and tracked:getState()
	end)
	local thunkError = thunkStore:dispatch(function() error("thunk-token", 0) end)
	thunkStore:dispatch({ type = "Add", by = 1 })
	local problem = thunkEvents[1]
	emit("thunk.custom", thunkValue, thunkError, thunkStore:getState(), #thunkEvents,
		problem and problem[1], problem and problem[2], problem and problem[3], problem and problem[4])
	thunkStore:destruct()
	local defaultThunk = Rodux.Store.new(numeric, 9, { Rodux.thunkMiddleware })
	local defaultResult = defaultThunk:dispatch(function(tracked, injected)
		return tracked:getState() == 9 and injected == nil
	end)
	emit("thunk.default", defaultResult)
	defaultThunk:destruct()

	-- Check actual logger output and recursive pretty printer using scalar
	-- keys, without depending on iteration order of a serialized table.
	local lines, oldOutput = {}, logger.outputFunction
	logger.outputFunction = function(line) table.insert(lines, line) end
	local loggingStore = Rodux.Store.new(numeric, 3, { Rodux.loggerMiddleware })
	loggingStore:dispatch({ type = "Unknown" })
	emit("logger", #lines, contains(lines[1], 'type = "Unknown" (string)'),
		contains(lines[1], "State changed to: 3 (number)"))
	emit("pretty", prettyPrint({ only = { nested = false } }), prettyPrint("a\nb"), prettyPrint(nil))
	logger.outputFunction = oldOutput
	loggingStore:destruct()

	-- Error reporting must keep the previous state, action order and recovery.
	local errorEvents = {}
	local reducerErrorFragments = {
		["@@INIT"] = "reducer-token",
		Bad = "reducer-token",
		Nested = "Reducers may not dispatch actions",
		Read = "while the reducer is executing",
		Connect = "while the reducer is executing",
		Disconnect = "while the reducer is executing",
	}
	local reporter = {
		reportReducerError = function(prev, a, diagnostic)
			table.insert(errorEvents, { prev, a.type, diagnostic.message,
				contains(diagnostic.thrownValue, reducerErrorFragments[a.type]) })
		end,
		reportUpdateError = function(prev, current, history, diagnostic)
			local types = {}
			for _, item in ipairs(history) do table.insert(types, item.type) end
			table.insert(errorEvents, { prev, current, table.concat(types, ","), diagnostic.message,
				contains(diagnostic.thrownValue, "listener-token"),
				contains(diagnostic.thrownValue, "Attempted to yield") })
		end,
	}
	local guarded
	local activeConnection
	guarded = Rodux.Store.new(function(state, a)
		if a.type == "@@INIT" or a.type == "Bad" then error("reducer-token", 0) end
		if a.type == "Nested" then guarded:dispatch({ type = "Inner" }) end
		if a.type == "Read" then guarded:getState() end
		if a.type == "Connect" then guarded.changed:connect(function() end) end
		if a.type == "Disconnect" then activeConnection.disconnect() end
		return numeric(state, a)
	end, 30, nil, reporter)
	activeConnection = guarded.changed:connect(function() end)
	guarded:dispatch({ type = "Bad" })
	guarded:dispatch({ type = "Nested" })
	guarded:dispatch({ type = "Read" })
	guarded:dispatch({ type = "Connect" })
	guarded:dispatch({ type = "Disconnect" })
	emit("errors.validation",
		rejects(function() guarded:dispatch(false) end, "Actions must be tables"),
		rejects(function() guarded:dispatch({}) end, "undefined 'type'"))
	activeConnection.disconnect()
	local throwing = guarded.changed:connect(function() error("listener-token", 0) end)
	guarded:dispatch({ type = "Add", by = 2 })
	guarded:flush()
	throwing.disconnect()
	local yielding = guarded.changed:connect(function() coroutine.yield("yield-token") end)
	guarded:dispatch({ type = "Add", by = 3 })
	guarded:flush()
	yielding.disconnect()
	local finalChange
	guarded.changed:connect(function(current, prior) finalChange = { current, prior } end)
	guarded:dispatch({ type = "Add", by = 4 })
	guarded:flush()
	emit("errors.events", errorEvents)
	emit("errors.recovery", guarded:getState(), finalChange)
	guarded:destruct()

	-- Signal snapshots the listener list while dispatching. A listener added
	-- during fire runs on the next notification; a removed listener is skipped.
	local signal, sequence, second = Signal.new(), {}, nil
	local first
	first = signal:connect(function(...)
		local args = table.pack(...)
		table.insert(sequence, { "first", args.n, args[1], args[3] })
		second.disconnect()
		first.disconnect()
		signal:connect(function(x) table.insert(sequence, { "late", x }) end)
	end)
	second = signal:connect(function() table.insert(sequence, { "removed" }) end)
	signal:connect(function(x) table.insert(sequence, { "retained", x }) end)
	signal:fire("x", nil, false, nil)
	signal:fire("y")
	emit("signal.order", sequence)
	emit("signal.errors",
		rejects(function() signal:connect(false) end, "Expected the listener to be a function"),
		rejects(second.disconnect, "was already disconnected"))

	local function echo(...) return ... end
	result = table.pack(NoYield(echo, "a", nil, false, nil))
	emit("no-yield.arity", result.n, table.unpack(result, 1, result.n))
	emit("no-yield.errors",
		rejects(function() NoYield(function() coroutine.yield() end) end, "Attempted to yield"),
		rejects(function() NoYield(function() error("text-token", 0) end) end, "text-token"),
		rejects(function() NoYield(function() error(12345, 0) end) end, "12345"))
end
