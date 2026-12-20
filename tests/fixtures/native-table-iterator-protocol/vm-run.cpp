#include <fstream>
#include <iostream>
#include <iterator>
#include <string>

extern "C" {
#include "lua.h"
#include "lualib.h"
}

static int replacement_step(lua_State* state)
{
    if (!lua_isnil(state, 2))
        return 0;
    lua_pushinteger(state, 1);
    lua_pushinteger(state, 99);
    return 2;
}

static int replacement_factory(lua_State* state)
{
    lua_pushcfunction(state, replacement_step, "replacement_step");
    lua_pushvalue(state, 1);
    lua_pushnil(state);
    return 3;
}

int main(int argc, char** argv)
{
    if (argc != 3)
        return 64;
    std::ifstream file(argv[2], std::ios::binary);
    if (!file)
        return 66;
    std::string bytes{std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
    lua_State* state = luaL_newstate();
    luaL_openlibs(state);
    const std::string mode = argv[1];
    if (mode != "safe" && mode != "unsafe" && mode != "unsafe-pairs" && mode != "unsafe-ipairs")
        return 64;
    if (mode == "unsafe-pairs" || mode == "unsafe-ipairs")
    {
        lua_pushcfunction(state, replacement_factory, "replacement_factory");
        lua_setglobal(state, mode.c_str() + 7);
    }
    lua_setsafeenv(state, LUA_GLOBALSINDEX, mode == "safe");
    int status = luau_load(state, "=loop_witness", bytes.data(), bytes.size(), 0);
    if (status == 0)
        status = lua_pcall(state, 0, LUA_MULTRET, 0);
    if (status != 0)
        std::cerr << lua_tostring(state, -1) << std::endl;
    if (status == 0)
        for (int i = 1; i <= lua_gettop(state); ++i)
            std::cout << lua_tointeger(state, i) << std::endl;
    lua_close(state);
    return status;
}
