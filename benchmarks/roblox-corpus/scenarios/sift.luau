return function(root, require, emit, _runtime)
    local Sift = require(root.src)
    assert(Sift.List == Sift.Array)
    local source = {false, 4, 7, 4}
    local order = {}
    local mapped = Sift.Array.map(source, function(v, i)
        table.insert(order, i)
        return if v == false then 0 else v + i
    end)
    local filtered = Sift.Array.filter(mapped, function(v) return v % 2 == 0 end)
    assert(Sift.Array.equals(source, {false,4,7,4}) and mapped[1] == 0 and mapped[3] == 10)
    assert(Sift.Array.equals(filtered, mapped) and Sift.Array.equals(order, {1,2,3,4}))
    emit("sift.array", order, source, mapped, filtered)

    -- The second length read only occurs on the true branch, and must not be
    -- folded into the first: Luau tables can observe __len.
    local lengthCalls = 0
    local function sized(result)
        return setmetatable({4,7}, {__len = function()
            lengthCalls += 1
            return result
        end})
    end
    local nonTable, firstFalse, matchesArray = Sift.Array.is(4), Sift.Array.is(sized(0)), Sift.Array.is(sized(2))
    assert(nonTable == false and firstFalse == false and matchesArray == true and lengthCalls == 3)
    emit("sift.array-guard", nonTable, firstFalse, matchesArray, lengthCalls)

    local leaf = {3, 4}
    local nested = {2, leaf}
    local toFlatten = {1, nested, false}
    local all = Sift.Array.flatten(toFlatten)
    local invalid = Sift.Array.flatten(toFlatten, "not a numeric depth")
    local once = Sift.Array.flatten(toFlatten, 1)
    local zero = Sift.Array.flatten(toFlatten, 0)
    local nan = Sift.Array.flatten(toFlatten, 0 / 0)
    assert(Sift.Array.equals(all, {1, 2, 3, 4, false}) and Sift.Array.equals(invalid, all))
    assert(Sift.Array.equals(once, {1, 2, leaf, false}) and once[3] == leaf)
    assert(Sift.Array.equals(zero, toFlatten) and zero[2] == nested and Sift.Array.equals(nan, zero))
    emit("sift.flatten-defaults", all, invalid, once, zero, nan)

    local inputs = {4, 2, 3}
    local reduceOrder, compared = {}, {}
    local sum = Sift.Array.reduce(inputs, function(acc, value, index, owner)
        assert(owner == inputs)
        table.insert(reduceOrder, index)
        return acc + value
    end, 0)
    local sorted = Sift.Array.sort(inputs, function(a, b)
        table.insert(compared, {a, b})
        return a < b
    end)
    assert(sum == 9 and Sift.Array.equals(reduceOrder, {1, 2, 3}))
    assert(#compared > 0 and Sift.Array.equals(sorted, {2, 3, 4}) and Sift.Array.equals(inputs, {4, 2, 3}))
    emit("sift.collection-callbacks", sum, reduceOrder, sorted, compared)

    local sourceItems, targetIdentity, callbackOrder = {5, 6, 7}, {}, {}
    local projected = Sift.Array.map(sourceItems, function(item, index, owner)
        assert(owner == sourceItems and item == sourceItems[index])
        table.insert(callbackOrder, index)
        if index == 1 then return false, "discarded" end
        if index == 2 then return nil, "also discarded" end
        return targetIdentity, 9
    end)
    assert(#projected == 2 and projected[1] == false and projected[2] == targetIdentity)
    assert(Sift.Array.equals(callbackOrder, {1, 2, 3}))
    emit("sift.generic-projection", callbackOrder, projected[1], projected[2] == targetIdentity)

    local base = {1, 2, 3}
    local pushed = Sift.Array.push(base, false, nil, 5)
    local inserted = Sift.Array.insert(base, 2, "new")
    local unchanged = Sift.Array.insert(base, 10, "ignored")
    assert(Sift.Array.equals(pushed, {1, 2, 3, false}))
    assert(Sift.Array.equals(inserted, {1, "new", 2, 3}) and unchanged == base)
    emit("sift.generic-pack", pushed, inserted, unchanged == base)

    local opaqueKey, opaqueValue = {}, {}
    local record = {[opaqueKey] = opaqueValue, [false] = false, skip = true}
    local projectedRecord = Sift.Dictionary.filter(record, function(v, key, owner)
        assert(owner == record and owner[key] == v)
        return key ~= "skip"
    end)
    assert(projectedRecord[opaqueKey] == opaqueValue and projectedRecord[false] == false and projectedRecord.skip == nil)
    emit("sift.generic-dictionary", projectedRecord[opaqueKey] == opaqueValue, projectedRecord[false], projectedRecord.skip == nil)

    local truthInputs, truthCalls = {false, 1, "x"}, {}
    local everything = Sift.Array.filter(truthInputs)
    local any = Sift.Array.some(truthInputs, function(item, index, owner)
        assert(owner == truthInputs and owner[index] == item)
        table.insert(truthCalls, index)
        if index == 2 then return 0, "unused" end
        return nil, true
    end)
    assert(Sift.Array.equals(everything, truthInputs) and any == true and Sift.Array.equals(truthCalls, {1, 2}))
    emit("sift.generic-predicate", everything, any, truthCalls)

    local entryKey, entryValue = {}, {}
    local toProject = {[entryKey] = entryValue, [false] = false, label = 8}
    local entries = Sift.Dictionary.entries(toProject)
    local keys, values = Sift.Dictionary.keys(toProject), Sift.Dictionary.values(toProject)
    local rebuiltDictionary = {}
    for _, pair in ipairs(entries) do rebuiltDictionary[pair[1]] = pair[2] end
    assert(#entries == 3 and #keys == 3 and #values == 3)
    assert(table.find(keys, entryKey) and table.find(keys, false))
    assert(table.find(values, entryValue) and table.find(values, false))
    assert(rebuiltDictionary[entryKey] == entryValue and rebuiltDictionary[false] == false and rebuiltDictionary.label == 8)
    emit("sift.dictionary-projection", #entries, #keys, #values, rebuiltDictionary[false], rebuiltDictionary.label)

    local mapKey, mapIdentity = {}, {}
    local dictionaryToMap = {[false] = "fallback", [mapKey] = "identity", old = "move", removed = "drop"}
    local seenKeys = {}
    local mappedDictionary = Sift.Dictionary.map(dictionaryToMap, function(v, key, owner)
        assert(owner == dictionaryToMap and owner[key] == v and seenKeys[key] == nil)
        seenKeys[key] = true
        if key == false then return 0, false, "ignored" end
        if key == mapKey then return mapIdentity, nil, "ignored" end
        if key == "old" then return "moved", "newKey" end
        return nil, "discarded"
    end)
    assert(seenKeys[false] and seenKeys[mapKey] and seenKeys.old and seenKeys.removed)
    assert(mappedDictionary[false] == 0 and mappedDictionary[mapKey] == mapIdentity and mappedDictionary.newKey == "moved")
    assert(mappedDictionary.old == nil and mappedDictionary.discarded == nil)
    emit("sift.generic-dictionary-map", mappedDictionary[false], mappedDictionary[mapKey] == mapIdentity, mappedDictionary.newKey)

    local countSource, countCalls = {false, 1, "x"}, {}
    local numericCount = Sift.Array.count(countSource, function(v, index, owner)
        assert(owner == countSource and owner[index] == v)
        table.insert(countCalls, index)
        if index == 2 then return 0 end
        return false
    end)
    local membershipKey = {}
    local membershipInput = {[membershipKey] = "not a boolean", [false] = false}
    local membershipOutput = Sift.Set.filter(membershipInput)
    local memberCount = Sift.Set.count(membershipInput, function(key, owner)
        assert(owner == membershipInput)
        return key == membershipKey
    end)
    assert(numericCount == 1 and Sift.Array.equals(countCalls, {1, 2, 3}) and memberCount == 1)
    assert(membershipOutput[membershipKey] == true and membershipOutput[false] == true)
    emit("sift.generic-count-membership", numericCount, countCalls, memberCount, membershipOutput[false])

    local searchInput, searchOrder = {1, 2, 3}, {}
    local match = Sift.Array.findWhere(searchInput, function(value, index, owner)
        assert(owner == searchInput)
        table.insert(searchOrder, index)
        return value == 2
    end, -1)
    local last = Sift.Array.findWhereLast(searchInput, function(v) return v == 3 end, "default")
    local noMatch = table.pack(Sift.Array.findWhere(searchInput, function() return nil, true end))
    assert(match == 2 and last == 3 and noMatch.n == 0 and Sift.Array.equals(searchOrder, {2}))
    emit("sift.generic-search", match, last, noMatch.n, searchOrder)

    local needle = {}
    local equalityInput = {false, needle, false}
    local forward = Sift.Array.find(equalityInput, false, 2)
    local backward = Sift.Array.findLast(equalityInput, false, -1)
    local identityIndex = Sift.Array.find(equalityInput, needle)
    local noEquality = table.pack(Sift.Array.findLast(equalityInput, {}))
    assert(forward == 3 and backward == 1 and identityIndex == 2 and noEquality.n == 0)
    emit("sift.generic-equality-search", forward, backward, identityIndex, noEquality.n)

    local selectorIdentity = {}
    local selectorReads = {}
    local selectorSource = setmetatable({[selectorIdentity] = false}, {__index = function(_, key)
        table.insert(selectorReads, key)
        if key == "derived" then return 23 end
        return nil
    end})
    local selected = Sift.Dictionary.withKeys(selectorSource, selectorIdentity, "derived", "missing", nil, "ignored")
    assert(selected[selectorIdentity] == false and selected.derived == 23 and
        selected.missing == nil and selected.ignored == nil and selected ~= selectorSource)
    assert(Sift.Array.equals(selectorReads, {"derived", "missing"}))
    emit("sift.variadic-dictionary-selection", selected[selectorIdentity], selected.derived, selectorReads)

    local pairKey, pairValue = {}, {}
    local pairOrder = {}
    local pairKeys = {pairKey, false, "remove", "remove"}
    local pairValues = setmetatable({}, {__index = function(_, index)
        table.insert(pairOrder, index)
        if index == 1 then return pairValue end
        if index == 2 then return false end
        if index == 3 then return true end
        return nil
    end})
    local paired = Sift.Dictionary.fromArrays(pairKeys, pairValues)
    assert(paired[pairKey] == pairValue and paired[false] == false and paired.remove == nil)
    assert(Sift.Array.equals(pairOrder, {1, 2, 3, 4}))
    emit("sift.paired-dictionary", paired[pairKey] == pairValue, paired[false], paired.remove, pairOrder)

    local untouched = {1, 3}
    local middle = Sift.Array.insert(untouched, 2, 2, 8)
    local appended = Sift.Array.insert(untouched, 3, 4, 9)
    local ignored = Sift.Array.insert(untouched, 4, 7)
    assert(Sift.Array.equals(middle, {1, 2, 8, 3}) and
        Sift.Array.equals(appended, {1, 3, 4, 9}) and ignored == untouched)
    emit("sift.insert", untouched, middle, appended, ignored == untouched)

    local left = {outer = {keep = 2, remove = 3}, untouched = false}
    local merged = Sift.Dictionary.mergeDeep(left, {outer = {remove = Sift.None, more = 4}})
    assert(merged.outer ~= left.outer and left.outer.remove == 3 and merged.outer.remove == nil)
    assert(merged.outer.keep == 2 and merged.outer.more == 4 and merged.untouched == false)
    local route
    local updated = Sift.Dictionary.update(merged, "untouched", function()
        route = "updater"
        return "present"
    end, function(key)
        assert(key == "untouched")
        route = "fallback"
        return "observed"
    end)
    -- Pinned Sift uses truthiness for this branch: false takes the fallback.
    assert(route == "fallback" and updated.untouched == "observed" and merged.untouched == false)
    emit("sift.dictionary", left, merged, updated, route)

    local setA, setB = Sift.Array.toSet({"a", "b", "a"}), Sift.Array.toSet({"b", "c"})
    local intersection = Sift.Set.intersection(setA, setB)
    assert(intersection.b and not intersection.a and not intersection.c)
    assert(setA.a and setA.b and not setA.c)
    local frozen = Sift.Dictionary.freezeDeep({outer = {v = 7}})
    assert(table.isfrozen(frozen) and table.isfrozen(frozen.outer))
    local ok = pcall(function() frozen.outer.v = 9 end)
    assert(not ok and frozen.outer.v == 7)
    emit("sift.set-and-freeze", setA, setB, intersection, ok)
end
