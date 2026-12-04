@echo off
setlocal
if not defined FACTORY_NODE set "FACTORY_NODE=node"
"%FACTORY_NODE%" "%~dp0..\bin\factory.mjs" %*
