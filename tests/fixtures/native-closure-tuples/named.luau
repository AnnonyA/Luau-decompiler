local function controls()
    local cell = 0
    local function inc()
        cell += 1
        return cell
    end
    local function get()
        return cell, nil
    end
    cell = 100
    return inc, get
end
local inc, get = controls()
print(get(), inc(), get(), inc == get)
