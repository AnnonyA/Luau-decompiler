local function range(firstItem, lastItem, strideItem)
    assert(type(firstItem) == "number", "firstItem must be a number")
    assert(type(lastItem) == "number", "lastItem must be a number")
    assert(type(strideItem) == "number", "strideItem must be a number")
    return firstItem + lastItem * strideItem, nil, strideItem, nil
end
local function swapped(leftItem, rightItem, countItem)
    assert(type(rightItem) == "number", "leftItem must be a number")
    assert(type(leftItem) == "number", "rightItem must be a number")
    assert(type(countItem) == "number", "countItem must be a number")
    return leftItem, nil, rightItem, countItem
end
local function conflicting(canonical, bound, increment)
    assert(type(canonical) == "number", "startAt must be a number")
    assert(type(bound) == "number", "stopAt must be a number")
    assert(type(increment) == "number", "stepBy must be a number")
    return canonical, nil, bound, increment
end
local function alternate()
    local function type(x)
        return if x == false then "not accepted" else "number"
    end
    return function(x, y, z)
        assert(type(x) == "number", "firstShadow must be a number")
        assert(type(y) == "number", "secondShadow must be a number")
        assert(type(z) == "number", "thirdShadow must be a number")
        return x, y, z
    end
end
return range, swapped, conflicting, function(key) return rawget(_G,key) end, alternate()
